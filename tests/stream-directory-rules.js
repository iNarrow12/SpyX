const projectId = "demo-stream-directory";
const namespace = `${projectId}-default-rtdb`;
const runId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function createUser(label) {
  const response = await fetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `${label}-${runId}@accounts.example.com`,
        password: "StreamRulesTest123!",
        returnSecureToken: true
      })
    }
  );
  const result = await response.json();
  assert(response.ok, `Could not create emulator test user: ${result.error?.message}`);
  return { uid: result.localId, token: result.idToken };
}

async function databaseRequest(path, token, method = "GET", value) {
  const url = new URL(`http://127.0.0.1:9000/${path}.json`);
  url.searchParams.set("ns", namespace);
  if (token) {
    url.searchParams.set("auth", token);
  }

  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: value === undefined ? undefined : JSON.stringify(value)
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data };
}

function expectAllowed(result, message) {
  assert(
    result.status >= 200 && result.status < 300,
    `${message}: expected success, got HTTP ${result.status} (${JSON.stringify(result.data)})`
  );
}

function expectDenied(result, message) {
  assert(
    result.status === 401 || result.status === 403,
    `${message}: expected permission denial, got HTTP ${result.status}`
  );
}

async function run() {
  const host = await createUser("host");
  const viewer = await createUser("viewer");
  const stranger = await createUser("stranger");
  const openHost = await createUser("openhost");
  const roomPath = `rooms/${host.uid}`;
  const salt = Buffer.alloc(16, 1).toString("base64");

  expectAllowed(
    await databaseRequest(`${roomPath}/hostUid`, host.token, "PUT", host.uid),
    "Host creates the room at its account UID"
  );
  expectDenied(
    await databaseRequest(
      `rooms/${host.uid}-second/hostUid`,
      host.token,
      "PUT",
      host.uid
    ),
    "Host cannot create a second room under a different key"
  );
  expectDenied(
    await databaseRequest(
      `${roomPath}/hostUid`,
      host.token,
      "PUT",
      host.uid
    ),
    "Host cannot overwrite the existing room claim"
  );

  expectAllowed(
    await databaseRequest(
      `${roomPath}/passwordRequired`,
      host.token,
      "PUT",
      true
    ),
    "Host marks the stream as password-protected"
  );
  expectAllowed(
    await databaseRequest(`${roomPath}/passwordSalt`, host.token, "PUT", salt),
    "Host writes the password salt"
  );
  expectAllowed(
    await databaseRequest(`${roomPath}/createdAt`, host.token, "PUT", Date.now()),
    "Host writes the creation time"
  );
  expectAllowed(
    await databaseRequest(
      `streamDirectory/${host.uid}`,
      host.token,
      "PUT",
      {
        uid: host.uid,
        name: `streamer-${runId}`,
        startedAt: Date.now(),
        passwordRequired: true
      }
    ),
    "Host publishes its active listing with an optional display name"
  );
  expectDenied(
    await databaseRequest(
      `streamDirectory/${host.uid}`,
      host.token,
      "PUT",
      { uid: host.uid, startedAt: Date.now(), passwordRequired: true }
    ),
    "Host cannot overwrite an existing active listing"
  );
  expectDenied(
    await databaseRequest(
      `streamDirectory/${stranger.uid}`,
      stranger.token,
      "PUT",
      { uid: stranger.uid, startedAt: Date.now(), passwordRequired: true }
    ),
    "Account cannot publish without owning the corresponding room"
  );

  const directory = await databaseRequest("streamDirectory", viewer.token);
  expectAllowed(directory, "Authenticated viewer reads the active directory");
  assert(
    directory.data[host.uid]?.uid === host.uid,
    "Directory contains the active streamer's Firebase UID"
  );
  expectDenied(
    await databaseRequest("streamDirectory", undefined),
    "Unauthenticated user cannot read the active directory"
  );

  expectAllowed(
    await databaseRequest(`presence/${viewer.uid}`, viewer.token, "PUT", {
      uid: viewer.uid,
      name: `viewer-${runId}`,
      updatedAt: Date.now()
    }),
    "Signed-in client publishes its own presence"
  );
  expectDenied(
    await databaseRequest(`presence/${host.uid}`, viewer.token, "PUT", {
      uid: host.uid,
      updatedAt: Date.now()
    }),
    "Client cannot publish another account's presence"
  );
  const presence = await databaseRequest("presence", viewer.token);
  expectAllowed(presence, "Authenticated client reads the online client list");
  assert(
    presence.data[viewer.uid]?.uid === viewer.uid,
    "Online client list contains the signed-in client UID"
  );
  expectDenied(
    await databaseRequest("presence", undefined),
    "Unauthenticated visitor cannot read the online client list"
  );
  expectAllowed(
    await databaseRequest(`presence/${viewer.uid}`, viewer.token, "DELETE"),
    "Client removes its presence on sign-out"
  );

  expectAllowed(
    await databaseRequest(
      `${roomPath}/offer`,
      host.token,
      "PUT",
      { type: "offer", sdp: "test-sdp" }
    ),
    "Host writes the offer"
  );
  expectDenied(
    await databaseRequest(`${roomPath}/offer`, viewer.token),
    "Viewer cannot read signaling before approval"
  );
  expectDenied(
    await databaseRequest(`${roomPath}/viewerUid`, viewer.token, "PUT", viewer.uid),
    "Viewer cannot claim its own viewer slot"
  );
  expectDenied(
    await databaseRequest(
      `${roomPath}/viewerDisconnects/${viewer.uid}`,
      viewer.token,
      "PUT",
      true
    ),
    "Viewer cannot signal a disconnect before being approved"
  );
  expectDenied(
    await databaseRequest(
      `${roomPath}/joinRequests/no-password`,
      viewer.token,
      "PUT",
      { uid: viewer.uid }
    ),
    "Viewer cannot bypass a required stream password"
  );

  const requestPath = `${roomPath}/joinRequests/request-test`;
  expectDenied(
    await databaseRequest(
      `${roomPath}/joinRequests/self-approved`,
      viewer.token,
      "PUT",
      { uid: viewer.uid, status: "approved" }
    ),
    "Viewer cannot self-approve a join request on creation"
  );
  expectDenied(
    await databaseRequest(
      `${roomPath}/joinRequests/self-denied-open`,
      viewer.token,
      "PUT",
      { uid: viewer.uid, status: "denied" }
    ),
    "Viewer cannot self-deny a protected request on creation"
  );
  expectDenied(
    await databaseRequest(
      `${roomPath}/joinRequests/wrong-proof-shape`,
      viewer.token,
      "PUT",
      { uid: viewer.uid, proof: "short", extra: "nope" }
    ),
    "Viewer cannot submit a malformed join request"
  );
  expectAllowed(
    await databaseRequest(
      requestPath,
      viewer.token,
      "PUT",
      { uid: viewer.uid, proof: "A".repeat(44) }
    ),
    "Viewer submits a password proof"
  );
  expectAllowed(
    await databaseRequest(requestPath, host.token),
    "Host reads the viewer request"
  );
  expectDenied(
    await databaseRequest(
      requestPath,
      viewer.token,
      "PATCH",
      { status: "approved", proof: null }
    ),
    "Viewer cannot approve its own request"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/viewerUid`,
      host.token,
      "PUT",
      viewer.uid
    ),
    "Host approves one viewer"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/viewerDisconnects/${viewer.uid}`,
      viewer.token,
      "PUT",
      true
    ),
    "Approved viewer can register disconnect cleanup"
  );
  expectDenied(
    await databaseRequest(
      `${roomPath}/viewerDisconnects/${stranger.uid}`,
      stranger.token,
      "PUT",
      true
    ),
    "Unapproved account cannot register disconnect cleanup"
  );
  expectAllowed(
    await databaseRequest(`${roomPath}/viewerDisconnects`, host.token),
    "Host reads viewer disconnect requests"
  );
  expectDenied(
    await databaseRequest(`${roomPath}/viewerDisconnects`, stranger.token),
    "Unapproved account cannot read viewer disconnect requests"
  );
  expectDenied(
    await databaseRequest(
      `${roomPath}/viewerUid`,
      host.token,
      "PUT",
      stranger.uid
    ),
    "Host cannot replace the assigned viewer"
  );
  expectAllowed(
    await databaseRequest(
      requestPath,
      host.token,
      "PATCH",
      { proof: null, status: "approved" }
    ),
    "Host clears the proof and marks approval"
  );
  expectAllowed(
    await databaseRequest(`${roomPath}/offer`, viewer.token),
    "Approved viewer reads signaling"
  );
  expectDenied(
    await databaseRequest(`${roomPath}/offer`, stranger.token),
    "Unapproved account cannot read signaling"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/joinRequests/request-test`,
      viewer.token,
      "DELETE"
    ),
    "Viewer removes its own request"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/answer`,
      viewer.token,
      "PUT",
      { type: "answer", sdp: "test-answer" }
    ),
    "Approved viewer writes the answer"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/candidates/${viewer.uid}/candidate-test`,
      viewer.token,
      "PUT",
      { candidate: "test-candidate" }
    ),
    "Approved viewer writes an ICE candidate"
  );
  expectAllowed(
    await databaseRequest(`${roomPath}/answer`, host.token, "DELETE"),
    "Host clears the old answer when the viewer disconnects"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/viewerDisconnects/${viewer.uid}`,
      host.token,
      "DELETE"
    ),
    "Host clears viewer disconnect cleanup after release"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/candidates/${viewer.uid}`,
      host.token,
      "DELETE"
    ),
    "Host clears the old viewer ICE candidates"
  );
  expectAllowed(
    await databaseRequest(`${roomPath}/viewerUid`, host.token, "DELETE"),
    "Host releases the viewer slot after disconnect"
  );
  expectDenied(
    await databaseRequest(
      `${roomPath}/viewerDisconnects/${viewer.uid}`,
      viewer.token,
      "PUT",
      true
    ),
    "Viewer cannot signal a disconnect after its slot is released"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/viewerUid`,
      host.token,
      "PUT",
      viewer.uid
    ),
    "Host can approve the same viewer again after release"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/viewerDisconnects/${viewer.uid}`,
      viewer.token,
      "PUT",
      true
    ),
    "Rejoining viewer can register disconnect cleanup again"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/viewerDisconnects/${viewer.uid}`,
      host.token,
      "DELETE"
    ),
    "Host clears disconnect cleanup from the rejoined viewer"
  );
  expectAllowed(
    await databaseRequest(`${roomPath}/viewerUid`, host.token, "DELETE"),
    "Host releases the rejoined viewer slot"
  );
  expectAllowed(
    await databaseRequest(
      `${roomPath}/viewerUid`,
      host.token,
      "PUT",
      stranger.uid
    ),
    "Host can approve a new viewer after releasing the previous slot"
  );
  const openRoomPath = `rooms/${openHost.uid}`;
  expectAllowed(
    await databaseRequest(
      `${openRoomPath}/hostUid`,
      openHost.token,
      "PUT",
      openHost.uid
    ),
    "Open-stream host creates its room"
  );
  expectAllowed(
    await databaseRequest(
      `${openRoomPath}/passwordRequired`,
      openHost.token,
      "PUT",
      false
    ),
    "Host marks the stream as password-free"
  );
  expectDenied(
    await databaseRequest(
      `${openRoomPath}/passwordSalt`,
      openHost.token,
      "PUT",
      salt
    ),
    "Password-free stream cannot publish a password salt"
  );
  expectAllowed(
    await databaseRequest(
      `streamDirectory/${openHost.uid}`,
      openHost.token,
      "PUT",
      {
        uid: openHost.uid,
        startedAt: Date.now(),
        passwordRequired: false
      }
    ),
    "Host publishes a password-free stream"
  );
  const openRequestPath = `${openRoomPath}/joinRequests/open-request`;
  expectAllowed(
    await databaseRequest(
      openRequestPath,
      viewer.token,
      "PUT",
      { uid: viewer.uid }
    ),
    "Viewer requests an open stream without a password proof"
  );
  expectAllowed(
    await databaseRequest(
      openRequestPath,
      openHost.token,
      "PATCH",
      { status: "approved" }
    ),
    "Host approves a password-free viewer request"
  );
  expectAllowed(
    await databaseRequest(`streamDirectory/${host.uid}`, host.token, "DELETE"),
    "Host removes its active listing"
  );
  expectAllowed(
    await databaseRequest(roomPath, host.token, "DELETE"),
    "Host removes its room"
  );
  console.log("Stream directory and room authorization checks passed.");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

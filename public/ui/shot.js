import { getShot, formatShotTime } from "./shots.js";

const image = document.querySelector("#shot-image");
const caption = document.querySelector("#shot-caption");

function showMessage(message) {
  if (caption) {
    caption.hidden = false;
    caption.textContent = message;
  }
}

async function loadShot() {
  const id = new URLSearchParams(window.location.search).get("id");
  if (!id) {
    showMessage("No screenshot was requested.");
    return;
  }
  let shot;
  try {
    shot = await getShot(id);
  } catch (error) {
    showMessage(`Could not read this screenshot: ${error.message}`);
    return;
  }
  if (!shot || !shot.dataUrl) {
    showMessage("This screenshot is no longer saved in this browser.");
    return;
  }
  const date = new Date(shot.createdAt).toLocaleDateString([], {
    month: "short",
    day: "numeric"
  });
  const time = formatShotTime(shot.createdAt);
  const title = `${date} · ${time}`;
  document.title = `${title} · Screenshot`;
  if (caption) {
    // The caption is for errors only; keeping it visible would push the image
    // off vertical center.
    caption.hidden = true;
  }
  if (image) {
    image.src = shot.dataUrl;
    image.alt = shot.label
      ? `Screenshot of ${shot.label} from ${title}`
      : `Screenshot from ${title}`;
    image.hidden = false;
  }
}

loadShot();

/**
 * Two-tab switcher for the right panel (Clients / Screenshots).
 * The tab that already carries `is-active` in the markup is the one shown.
 */
export function mountPanelTabs({ tabs, panels }) {
  const tabList = tabs.filter(Boolean);
  const panelList = panels.filter(Boolean);

  function select(activeTab) {
    const targetId = activeTab.getAttribute("aria-controls");
    for (const tab of tabList) {
      const isActive = tab === activeTab;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
      tab.tabIndex = isActive ? 0 : -1;
    }
    for (const panel of panelList) {
      panel.hidden = panel.id !== targetId;
    }
  }

  for (const tab of tabList) {
    tab.addEventListener("click", () => select(tab));
  }

  const initial = tabList.find((tab) => tab.classList.contains("is-active")) || tabList[0];
  if (initial) {
    select(initial);
  }

  return { select };
}

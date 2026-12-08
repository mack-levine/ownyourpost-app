// The extension's service worker. It adds two right-click items and opens the side panel; it never reads or
// changes the page. Chrome hands it only the words a person selected and the page's address
// (contextMenus OnClickData), so nothing is taken from a platform behind a login.

const MENU = [
  { id: 'oyp-start', title: 'Start a draft with this text', contexts: ['selection'] },
  { id: 'oyp-save', title: 'Save to my ideas', contexts: ['selection', 'link', 'page'] },
];

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const item of MENU) chrome.contextMenus.create(item);
  });
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => console.error(error));

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || tab.windowId === undefined || tab.windowId < 0) return;
  // sidePanel.open needs the click itself, so it runs before anything is awaited.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch((error) => console.error(error));
  const selected = info.selectionText ?? '';
  const handoff = {
    kind: info.menuItemId === 'oyp-start' ? 'start' : 'save',
    text: selected,
    url: selected ? (info.pageUrl ?? '') : (info.linkUrl ?? info.pageUrl ?? ''),
    title: !selected && info.linkUrl ? '' : (tab?.title ?? ''),
    at: Date.now(),
  };
  // One slot per window, read by that window's panel (sidepanel.js takeHandoff).
  chrome.storage.session.set({ [`handoff:${tab.windowId}`]: handoff }).catch((error) => console.error(error));
});

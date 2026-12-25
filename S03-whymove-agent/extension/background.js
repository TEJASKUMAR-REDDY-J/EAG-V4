// Opens the side panel, and keeps price watches running after the conversation ends.
import { currentPrice, crossed } from './tools.js';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
chrome.alarms.create('watch', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(a => a.name === 'watch' && checkWatches());

async function checkWatches() {
  const { watches = [] } = await chrome.storage.local.get('watches');
  for (const w of watches) {
    let price;
    try { price = (await currentPrice(w.symbol)).price; } catch { continue; } // offline or busy: try again next minute
    const hit = crossed(price, w.direction, w.level);
    // re-read before writing: the user may have removed or added a watch meanwhile
    const { watches: now = [] } = await chrome.storage.local.get('watches');
    if (!now.some(x => x.id === w.id)) continue;
    await chrome.storage.local.set({ watches: hit ? now.filter(x => x.id !== w.id) : now.map(x => (x.id === w.id ? { ...x, last: price } : x)) });
    if (hit) await chrome.notifications.create({ type: 'basic', iconUrl: 'icons/128.png', title: `${w.symbol} is ${w.direction} ${w.level}`, message: `${w.name} is at ${price} ${w.currency}.`, priority: 2, requireInteraction: true });
  }
}
globalThis.checkWatches = checkWatches; // lets the test run a check without waiting a minute

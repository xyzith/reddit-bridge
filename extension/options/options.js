const box = document.getElementById('autoSaveBrowse');
const status = document.getElementById('status');

chrome.storage.local.get('autoSaveBrowse').then(({ autoSaveBrowse }) => {
  box.checked = autoSaveBrowse === true;
});

box.addEventListener('change', async () => {
  await chrome.storage.local.set({ autoSaveBrowse: box.checked });
  status.textContent = box.checked ? '已開啟' : '已關閉';
});

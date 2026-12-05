// Options script for Lettertube

document.addEventListener('DOMContentLoaded', () => {
  const apiKeyInput = document.getElementById('apiKey');
  const saveBtn = document.getElementById('saveBtn');
  const statusDiv = document.getElementById('status');

  // Load saved API key from chrome.storage.local
  chrome.storage.local.get(['tmdbApiKey'], (data) => {
    if (data.tmdbApiKey) {
      apiKeyInput.value = data.tmdbApiKey;
    }
  });

  // Save API key
  saveBtn.addEventListener('click', () => {
    const apiKey = apiKeyInput.value.trim();

    if (!apiKey) {
      statusDiv.textContent = 'Please enter a valid API key.';
      statusDiv.className = 'error';
      return;
    }

    chrome.storage.local.set({ tmdbApiKey: apiKey }, () => {
      statusDiv.textContent = 'Settings saved successfully!';
      statusDiv.className = 'success';
      setTimeout(() => {
        statusDiv.textContent = '';
      }, 3000);
    });
  });
});

document.addEventListener('DOMContentLoaded', () => {
  let attempts = 0;
  const maxAttempts = 5;

  const defaultText = 'Works out of the box. Open a movie trailer on YouTube and click the Lettertube button.';

  function fetchMovie() {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab || !tab.id) {
        renderState({ status: 'none' });
        return;
      }

      chrome.tabs.sendMessage(tab.id, { action: 'getCurrentMovie' }, (response) => {
        if (chrome.runtime.lastError) {
          renderState({ status: 'none' });
          return;
        }

        const data = response || { status: 'none' };

        if (data.status === 'loading' && attempts < maxAttempts) {
          attempts++;
          renderState(data);
          setTimeout(fetchMovie, 1000);
        } else {
          renderState(data);
        }
      });
    });
  }

  function renderState(data) {
    const contentArea = document.getElementById('content-area');
    if (!contentArea) return;

    contentArea.innerHTML = '';

    if (data.status === 'found' && data.url) {
      if (data.title) {
        const titleEl = document.createElement('div');
        titleEl.className = 'movie-title';
        titleEl.textContent = data.title;
        contentArea.appendChild(titleEl);
      }

      const btn = document.createElement('a');
      btn.className = 'letterboxd-btn';
      btn.href = data.url;
      btn.target = '_blank';
      btn.rel = 'noopener';

      const isSearch = data.url.includes('/search/films/');
      btn.textContent = isSearch ? 'Search on Letterboxd' : 'Open on Letterboxd';

      contentArea.appendChild(btn);
    } else if (data.status === 'loading') {
      const p = document.createElement('p');
      p.id = 'message';
      p.textContent = 'Looking for the movie...';
      contentArea.appendChild(p);
    } else {
      const p = document.createElement('p');
      p.id = 'message';
      p.textContent = defaultText;
      contentArea.appendChild(p);
    }
  }

  fetchMovie();
});

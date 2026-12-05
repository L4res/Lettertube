// Background script for Lettertube
// Handles TMDB API searches across multiple languages, scoring, and chrome.storage.local caching.

const LANGUAGES = ['pt-BR', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'it-IT', 'ja-JP'];

// Helper to sanitize strings for comparison
function normalize(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .trim();
}

// Calculate similarity score between video info and TMDB movie
function scoreMovieMatch(movie, cleanTitle, videoYear, videoDescription) {
  let score = 0;
  const movieTitle = normalize(movie.title || '');
  const originalTitle = normalize(movie.original_title || '');
  const targetTitle = normalize(cleanTitle);

  // Title matching
  if (movieTitle === targetTitle || originalTitle === targetTitle) {
    score += 50;
  } else if (movieTitle.includes(targetTitle) || targetTitle.includes(movieTitle)) {
    score += 30;
  } else if (originalTitle.includes(targetTitle) || targetTitle.includes(originalTitle)) {
    score += 25;
  } else {
    // Check word intersection
    const targetWords = new Set(targetTitle.split(/\s+/));
    const movieWords = new Set(movieTitle.split(/\s+/));
    let common = 0;
    for (const w of targetWords) {
      if (w.length > 2 && movieWords.has(w)) common++;
    }
    if (common > 0) {
      score += common * 10;
    } else {
      return 0; // Too dissimilar
    }
  }

  // Year matching
  if (videoYear && movie.release_date) {
    const movieYear = movie.release_date.substring(0, 4);
    if (movieYear === videoYear) {
      score += 30;
    } else if (Math.abs(parseInt(movieYear) - parseInt(videoYear)) <= 1) {
      score += 15; // Allow 1 year difference
    } else {
      score -= 20; // Year mismatch penalty
    }
  }

  // Description / Overview matching (if description exists)
  if (videoDescription && movie.overview) {
    const normDesc = normalize(videoDescription);
    const normOverview = normalize(movie.overview);
    // Check for common keywords or actor/director mentions if present
    const overviewWords = normOverview.split(/\s+/).filter(w => w.length > 4);
    let descMatches = 0;
    for (const ow of overviewWords) {
      if (normDesc.includes(ow)) descMatches++;
    }
    if (descMatches >= 2) {
      score += 20;
    }
  }

  // Popularity tie-breaker
  if (movie.popularity) {
    score += Math.min(movie.popularity / 50, 10);
  }

  return score;
}

async function searchTMDB(queryInfo) {
  const { apiKey, cleanTitle, year, description } = queryInfo;
  if (!apiKey || !cleanTitle) return { error: 'NO_API_KEY' };

  // Check cache first using chrome.storage.local
  const cacheKey = `cache_${cleanTitle}_${year || 'noyear'}`;
  try {
    const cached = await chrome.storage.local.get([cacheKey]);
    if (cached[cacheKey]) {
      return cached[cacheKey];
    }
  } catch (e) {
    console.error('Lettertube: Cache read error', e);
  }

  let bestMatch = null;
  let highestScore = -1;

  for (const lang of LANGUAGES) {
    try {
      const url = `https://api.themoviedb.org/3/search/movie?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(cleanTitle)}&language=${lang}&include_adult=false${year ? `&primary_release_year=${year}` : ''}`;
      const response = await fetch(url);
      
      if (response.status === 401) {
        return { error: 'INVALID_API_KEY' };
      }
      if (!response.ok) {
        continue;
      }

      const data = await response.json();
      if (data && data.results && data.results.length > 0) {
        for (const movie of data.results) {
          const score = scoreMovieMatch(movie, cleanTitle, year, description);
          if (score > highestScore) {
            highestScore = score;
            bestMatch = {
              id: movie.id,
              title: movie.title,
              release_date: movie.release_date,
              score: score
            };
          }
        }
      }
    } catch (err) {
      console.error(`Lettertube: Error searching TMDB in ${lang}`, err);
    }

    // If we found a very strong match, stop searching other languages
    if (highestScore >= 70) break;
  }

  let result = null;
  if (bestMatch && highestScore >= 35) {
    result = { tmdbId: bestMatch.id, title: bestMatch.title, score: highestScore };
  } else {
    result = { notFound: true };
  }

  // Save to chrome.storage.local cache
  try {
    await chrome.storage.local.set({ [cacheKey]: result });
  } catch (e) {
    console.error('Lettertube: Cache write error', e);
  }

  return result;
}

// Listen to messages from content script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'searchMovie') {
    searchTMDB(request)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ error: err.message }));
    return true; // Keep message channel open for async response
  }
});

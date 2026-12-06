// Background script for Lettertube
// Handles Wikidata searches, scoring, and chrome.storage.local caching.

console.log('[Lettertube] Background service worker / script initialized.');

function sanitizeSearchTerm(str) {
  if (!str) return '';
  return str
    .replace(/[\/\\]/g, ' ')
    .replace(/[\(\)\[\]\{\}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s\-\–—:\.,\|\/\(\)\[\]\{\}]+|[\s\-\–—:\.,\|\/\(\)\[\]\{\}]+$/g, '')
    .trim();
}

function createSlug(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/--+/g, '-');
}

const forbiddenProductionTerms = [
  'produziram', 'produzido', 'produção', 'produzindo', 'producer', 'producers', 'production',
  'roteiro', 'screenplay', 'written', 'escrito', 'writer', 'writers',
  'elenco', 'cast', 'equipe', 'crew',
  'diretor de fotografia', 'cinematography', 'director of photography', 'fotografia',
  'compositor', 'music', 'composer', 'soundtrack', 'trilha sonora',
  'figurinista', 'costume', 'costumes',
  'editor', 'montagem', 'editing',
  'stunt', 'dublagem', 'dubbed', 'dub', 'voz', 'voice',
  'realização', 'realizado', 'dirigido', 'directed', 'diretor', 'director', 'direção',
  'estrelando', 'starring', 'com', 'with', 'actors', 'actress', 'reparto', 'con', 'avec',
  'trailer', 'official', 'oficial', 'filme', 'movie', 'film',
  'pictures', 'studios', 'films', 'channel', 'entertainment'
];

function sanitizeNameString(name) {
  if (!name || typeof name !== 'string') return '';
  let cleaned = name.replace(/\([^)]*\)/g, '').replace(/["'][^"']*["']/g, '').trim();
  if (cleaned.length < 3) return '';
  const lower = cleaned.toLowerCase();
  if (lower === 'inválido' || lower === 'invalid' || lower === 'null' || lower === 'undefined') return '';
  if (forbiddenProductionTerms.some(term => lower.includes(term))) return '';
  if (!/\s/.test(cleaned) && /[a-zà-ú][A-ZÀ-Ú]/.test(cleaned)) return '';
  if (/^(a|an|the|o|um|uma)\b/i.test(cleaned)) return '';
  return cleaned;
}

function sanitizeDirector(director) {
  if (!director) return [];
  const dirArr = Array.isArray(director) ? director : [director];
  const valid = [];
  for (const d of dirArr) {
    const cleaned = sanitizeNameString(d);
    if (cleaned && !valid.includes(cleaned)) {
      valid.push(cleaned);
    }
  }
  return valid.slice(0, 1);
}

function sanitizeCast(cast) {
  if (!cast) return [];
  const castArr = Array.isArray(cast) ? cast : [cast];
  const valid = [];
  for (const c of castArr) {
    const cleaned = sanitizeNameString(c);
    if (cleaned && !valid.includes(cleaned)) {
      valid.push(cleaned);
    }
  }
  return valid.slice(0, 2);
}

function buildAdvancedLetterboxdSearch(cleanTitle, year, director = [], cast = [], includeFilters = false) {
  const cleanT = sanitizeSearchTerm(cleanTitle);
  const encodedQuery = encodeURIComponent(cleanT);
  const url = `https://letterboxd.com/search/films/${encodedQuery}/`;

  const reason = `Chosen URL: ${url} - Reason: Simple title search for "${cleanT}".`;
  console.log('[Lettertube]', reason);

  return {
    url,
    title: cleanT || cleanTitle,
    score: 0,
    appliedFilters: {},
    reason
  };
}

function normalize(str) {
  if (!str) return '';
  return sanitizeSearchTerm(str).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, '').trim();
}

function scoreWikidataMatch(labels, originalTitles, itemYear, cleanTitle, videoYear, videoDescription, sitelinksCount, itemReleaseDate, uploadDate, videoDirectors = [], videoCast = [], itemDirectors = [], itemCast = []) {
  let score = 0;
  const targetTitle = normalize(cleanTitle);

  let titleMatched = false;
  let matchedOriginal = false;

  if (originalTitles && originalTitles.length > 0) {
    for (const ot of originalTitles) {
      const normOt = normalize(ot);
      if (normOt === targetTitle) {
        score += 75;
        titleMatched = true;
        matchedOriginal = true;
        break;
      } else if (normOt.includes(targetTitle) || targetTitle.includes(normOt)) {
        score = Math.max(score, 50);
        titleMatched = true;
        matchedOriginal = true;
      }
    }
  }

  for (const lang of Object.keys(labels)) {
    const label = normalize(labels[lang].value || '');
    if (label === targetTitle) {
      score = Math.max(score, matchedOriginal ? score + 10 : 50);
      titleMatched = true;
      break;
    } else if (label.includes(targetTitle) || targetTitle.includes(label)) {
      score = Math.max(score, 30);
      titleMatched = true;
    } else {
      const targetWords = new Set(targetTitle.split(/\s+/));
      const labelWords = new Set(label.split(/\s+/));
      let common = 0;
      for (const w of targetWords) {
        if (w.length > 2 && labelWords.has(w)) common++;
      }
      if (common > 0) {
        score = Math.max(score, common * 10);
        titleMatched = true;
      }
    }
  }

  if (!titleMatched) return 0;

  // Director refinement signal / conflict penalty
  if (videoDirectors && videoDirectors.length > 0 && itemDirectors && itemDirectors.length > 0) {
    let directorMatched = false;
    for (const vd of videoDirectors) {
      const normVd = normalize(vd);
      for (const idir of itemDirectors) {
        const normIdir = normalize(idir);
        if (normIdir.includes(normVd) || normVd.includes(normIdir)) {
          directorMatched = true;
          break;
        }
      }
      if (directorMatched) break;
    }
    if (directorMatched) {
      score += 40;
      console.log('[Lettertube] Director refinement bonus (+40 points) - video director matches item director(s):', itemDirectors);
    } else {
      score -= 20;
      console.log('[Lettertube] Director conflict penalty (-20 points) applied - video directors:', videoDirectors, 'do not match item directors:', itemDirectors);
    }
  }

  // Cast refinement signal / conflict penalty
  if (videoCast && videoCast.length > 0 && itemCast && itemCast.length > 0) {
    let castMatches = 0;
    for (const vc of videoCast) {
      const normVc = normalize(vc);
      for (const icast of itemCast) {
        const normIcast = normalize(icast);
        if (normIcast.includes(normVc) || normVc.includes(normIcast)) {
          castMatches++;
          break;
        }
      }
    }
    if (castMatches > 0) {
      const castBonus = Math.min(castMatches * 15, 30);
      score += castBonus;
      console.log('[Lettertube] Cast refinement bonus (+', castBonus, ' points, matches:', castMatches, ') - video cast matches item cast:', itemCast);
    } else {
      score -= 15;
      console.log('[Lettertube] Cast conflict penalty (-15 points) applied - video cast:', videoCast, 'does not match item cast:', itemCast);
    }
  }

  if (videoYear && itemYear) {
    const vYearInt = parseInt(videoYear);
    const iYearInt = parseInt(itemYear);
    const yearDiff = Math.abs(iYearInt - vYearInt);

    if (yearDiff > 2) {
      console.log('[Lettertube] Rigid year filter rejected candidate:', cleanTitle, 'itemYear:', itemYear, 'differs from videoYear:', videoYear, 'by more than 2 years (diff:', yearDiff, '). Score set to 0.');
      return 0;
    }

    if (iYearInt === vYearInt) {
      score += 30;
      console.log('[Lettertube] Exact year match bonus (+30 points) for itemYear:', itemYear, 'videoYear:', videoYear);
    } else if (yearDiff <= 1) {
      score += 15;
      console.log('[Lettertube] Close year match bonus (+15 points) for itemYear:', itemYear, 'videoYear:', videoYear);
    }
  } else if (uploadDate && itemReleaseDate) {
    const upDate = new Date(uploadDate);
    const relDate = new Date(itemReleaseDate);
    if (!isNaN(upDate.getTime()) && !isNaN(relDate.getTime())) {
      const upYear = upDate.getFullYear();
      const relYear = relDate.getFullYear();
      const yearDiff = upYear - relYear;

      console.log('[Lettertube] Testing candidate releaseDate:', itemReleaseDate, 'against uploadDate:', uploadDate, '(yearDiff:', yearDiff, 'years)');

      if (yearDiff > 5) {
        const targetWordsCount = cleanTitle.trim().split(/\s+/).length;
        if (targetWordsCount > 2) {
          score -= 25;
          console.log('[Lettertube] Penalty applied (-25 points) because uploadDate is recent but candidate releaseDate is old (', relYear, ') and cleanTitle has subtitle/differentiator:', cleanTitle);
        } else {
          console.log('[Lettertube] No date bonus applied for old candidate on recent upload.');
        }
      } else {
        const threeMonthsBefore = new Date(upDate);
        threeMonthsBefore.setMonth(threeMonthsBefore.getMonth() - 3);
        const thirtySixMonthsAfter = new Date(upDate);
        thirtySixMonthsAfter.setMonth(thirtySixMonthsAfter.getMonth() + 36);
        if (relDate >= threeMonthsBefore && relDate <= thirtySixMonthsAfter) {
          score += 35;
          console.log('[Lettertube] Date bonus applied (+35 points) for candidate release date:', itemReleaseDate, 'around uploadDate:', uploadDate);
        }
      }
    }
  }

  if (sitelinksCount !== undefined && sitelinksCount !== null) {
    const sitelinksBonus = Math.min(sitelinksCount / 5, 25);
    score += sitelinksBonus;
  }

  console.log('[Lettertube] Scored candidate:', cleanTitle, 'Score:', score);
  return score;
}


function extractClaimValueWithRank(claimsProp) {
  if (!claimsProp || !Array.isArray(claimsProp)) return [];
  const validClaims = claimsProp.filter(c => c.rank !== 'deprecated');
  if (validClaims.length === 0) return [];
  const results = [];
  for (const claim of validClaims) {
    if (claim && claim.mainsnak && claim.mainsnak.datavalue) {
      const val = claim.mainsnak.datavalue.value;
      if (typeof val === 'string') {
        results.push(val);
      } else if (val && val.text) {
        results.push(val.text);
      }
    }
  }
  return results;
}

function extractClaimValuesWithRank(claimsProp) {
  return extractClaimValueWithRank(claimsProp);
}

function extractOriginalTitle(claimsProp) {
  if (!claimsProp || !Array.isArray(claimsProp)) return null;
  const validClaims = claimsProp.filter(c => c.rank !== 'deprecated');
  if (validClaims.length === 0) return null;

  const preferred = validClaims.find(c => c.rank === 'preferred');
  const targetClaim = preferred || validClaims[0];

  if (targetClaim && targetClaim.mainsnak && targetClaim.mainsnak.datavalue) {
    const val = targetClaim.mainsnak.datavalue.value;
    if (typeof val === 'string') return val;
    if (val && val.text) return val.text;
  }
  return null;
}

// Check if entity is valid audiovisual work / film (P31 instance of film/movie/tv film/animated film) and NOT a person (Q5)
function isValidFilmEntity(claims) {
  if (!claims) return false;
  const p31Values = extractClaimValueWithRank(claims['P31']);
  
  if (p31Values.includes('Q5')) {
    console.log('[Lettertube] Rejecting entity: instance of human (Q5)');
    return false;
  }

  const hasFilmIdentifier = claims['P6127'] || claims['P4947'] || claims['P345'];
  if (hasFilmIdentifier) {
    return true;
  }

  const filmQids = ['Q11424', 'Q24862', 'Q506240', 'Q157640', 'Q229390', 'Q24856', 'Q2916896', 'Q3253769'];
  const isFilmInstance = p31Values.some(qid => filmQids.includes(qid));
  return isFilmInstance;
}



async function fetchAndParseEntities(entityIds, cleanTitle) {
  let rawCands = [];
  for (let i = 0; i < entityIds.length; i += 50) {
    const batchIds = entityIds.slice(i, i + 50);
    try {
      const getUrl = 'https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' + batchIds.join('|') + '&props=claims|labels|sitelinks&format=json&origin=*';
      const res = await fetch(getUrl);
      if (!res.ok) continue;
      const data = await res.json();
      if (data && data.entities) {
        for (const qid of Object.keys(data.entities)) {
          try {
            const entity = data.entities[qid];
            if (!entity || entity.missing) continue;
            const claims = entity.claims || {};
            if (!isValidFilmEntity(claims)) continue;
            if (!claims['P6127'] && !claims['P4947'] && !claims['P345']) continue;

            let itemYear = null;
            let itemReleaseDate = null;
            const p577Val = extractClaimValueWithRank(claims['P577'])[0];
            if (p577Val) {
              const timeStr = typeof p577Val === 'string' ? p577Val : p577Val.time;
              if (timeStr) {
                const ym = timeStr.match(/\b(19\d\d|20\d\d)\b/);
                if (ym) itemYear = ym[1];
                const parsedDate = new Date(timeStr);
                if (!isNaN(parsedDate.getTime())) {
                  itemReleaseDate = parsedDate;
                }
              }
            }

            const originalTitles = extractClaimValuesWithRank(claims['P1476']);
            const sitelinksCount = entity.sitelinks ? Object.keys(entity.sitelinks).length : 0;
            const labels = entity.labels || {};
            const originalTitlePropVal = extractOriginalTitle(claims['P1476']);
            const displayTitle = originalTitlePropVal || labels['en']?.value || labels['pt']?.value || Object.values(labels)[0]?.value || cleanTitle;

            rawCands.push({
              id: qid,
              title: displayTitle,
              year: itemYear,
              releaseDate: itemReleaseDate,
              sitelinks: sitelinksCount,
              entity: entity,
              claims: claims,
              labels: labels,
              originalTitles: originalTitles
            });
          } catch (entityErr) {}
        }
      }
    } catch (err) {}
  }
  return rawCands;
}

async function evaluateCandidates(rawCands, cleanTitle, year, description, uploadDate, director, cast) {
  const personQids = new Set();
  for (const rc of rawCands) {
    const p57Values = extractClaimValueWithRank(rc.claims['P57']);
    for (const p of p57Values) {
      const pqid = (typeof p === 'string' && p.startsWith('Q')) ? p : (p && p.id);
      if (pqid) personQids.add(pqid);
    }
    const p161Values = extractClaimValueWithRank(rc.claims['P161']);
    for (const p of p161Values) {
      const pqid = (typeof p === 'string' && p.startsWith('Q')) ? p : (p && p.id);
      if (pqid) personQids.add(pqid);
    }
  }

  let personLabelsMap = {};
  if (personQids.size > 0) {
    const personQidsArr = Array.from(personQids);
    for (let pIdx = 0; pIdx < personQidsArr.length; pIdx += 50) {
      const batchPersonQids = personQidsArr.slice(pIdx, pIdx + 50);
      try {
        const personRes = await fetch('https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' + batchPersonQids.join('|') + '&props=labels&format=json&origin=*');
        if (personRes.ok) {
          const personData = await personRes.json();
          if (personData && personData.entities) {
            for (const pqid of Object.keys(personData.entities)) {
              const pEntity = personData.entities[pqid];
              if (pEntity && pEntity.labels) {
                const pLabel = pEntity.labels['en']?.value || pEntity.labels['pt']?.value || Object.values(pEntity.labels)[0]?.value || '';
                if (pLabel) {
                  personLabelsMap[pqid] = pLabel;
                }
              }
            }
          }
        }
      } catch (e) {}
    }
  }

  let scoredCands = [];
  for (const rc of rawCands) {
    const itemDirectors = extractClaimValueWithRank(rc.claims['P57']).map(p => {
      const qid = (typeof p === 'string' && p.startsWith('Q')) ? p : (p && p.id);
      return qid ? (personLabelsMap[qid] || '') : (typeof p === 'string' ? p : '');
    }).filter(Boolean);

    const itemCast = extractClaimValueWithRank(rc.claims['P161']).map(p => {
      const qid = (typeof p === 'string' && p.startsWith('Q')) ? p : (p && p.id);
      return qid ? (personLabelsMap[qid] || '') : (typeof p === 'string' ? p : '');
    }).filter(Boolean);

    const score = scoreWikidataMatch(
      rc.labels, 
      rc.originalTitles, 
      rc.year, 
      cleanTitle, 
      year, 
      description, 
      rc.sitelinks, 
      rc.releaseDate, 
      uploadDate, 
      director || [], 
      cast || [], 
      itemDirectors, 
      itemCast
    );

    scoredCands.push({
      id: rc.id,
      title: rc.title,
      year: rc.year,
      releaseDate: rc.releaseDate,
      score: score,
      sitelinks: rc.sitelinks,
      entity: rc.entity
    });
  }
  scoredCands.sort((a, b) => b.score - a.score);
  return scoredCands;
}

async function runDirectorCastComplementarySearch(cleanTitle, director, cast, allEntityIds, WIKIDATA_LANGS) {
  console.log('[Lettertube] [Complementary Search] Using extracted director/cast in Wikidata search because primary search did not yield reliable score (>= 60) or had homonyms/ambiguity. Director:', director, 'Cast:', cast);
  
  let compEntityIds = [];
  const compTerms = [];
  if (director && director.length > 0) {
    compTerms.push(`${cleanTitle} ${director[0]}`);
  }
  if (cast && cast.length > 0) {
    compTerms.push(`${cleanTitle} ${cast[0]}`);
  }

  for (const term of compTerms) {
    for (const lang of WIKIDATA_LANGS.slice(0, 3)) {
      try {
        const compUrl = 'https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' + encodeURIComponent(term) + '&language=' + lang + '&uselang=' + lang + '&type=item&limit=5&format=json&origin=*';
        const res = await fetch(compUrl);
        if (res.ok) {
          const data = await res.json();
          if (data && data.search && Array.isArray(data.search)) {
            for (const item of data.search) {
              if (item.id && !allEntityIds.includes(item.id) && !compEntityIds.includes(item.id)) {
                compEntityIds.push(item.id);
                allEntityIds.push(item.id);
              }
            }
          }
        }
      } catch (e) {
        // ignore
      }
    }
  }

  return compEntityIds;
}

async function searchWikidata(queryInfo) {
  const { cleanTitle: rawCleanTitle, year, description, uploadDate, director = [], cast = [] } = queryInfo;
  const cleanTitle = sanitizeSearchTerm(rawCleanTitle);
  const validCast = sanitizeCast(cast);
  if (!cleanTitle) {
    console.log('[Lettertube] searchWikidata aborted: missing cleanTitle');
    return null;
  }

  console.log('[Lettertube] searchWikidata starting for cleaned title:', cleanTitle, 'year:', year, 'uploadDate:', uploadDate, 'director:', director, 'cast:', validCast);

  const uploadMonthKey = uploadDate ? uploadDate.substring(0, 7) : 'nodate';
  let hadError = false;
  const MIN_RELIABLE_SCORE = 60;
  const cacheKey = 'cache_v7_wikidata_' + cleanTitle + '_' + (year || 'noyear') + '_' + uploadMonthKey;
  try {
    const cached = await chrome.storage.session.get([cacheKey]);
    if (cached && cached[cacheKey]) {
      console.log('[Lettertube] Wikidata search result found in cache');
      return cached[cacheKey];
    }
  } catch (e) {
    console.error('[Lettertube] Cache read error', e);
  }

  const WIKIDATA_LANGS = ['pt', 'en', 'es', 'fr', 'de', 'it', 'ja'];
  let allEntityIds = [];
  let networkSuccess = false;

  const searchPromises = WIKIDATA_LANGS.map(async (lang) => {
    const searchUrl = 'https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' + encodeURIComponent(cleanTitle) + '&language=' + lang + '&uselang=' + lang + '&type=item&limit=10&format=json&origin=*';
    const res = await fetch(searchUrl);
    if (!res.ok) {
      throw new Error(`Wikidata search failed for lang ${lang}`);
    }
    const data = await res.json();
    return (data && data.search && Array.isArray(data.search)) ? data.search.map(item => item.id) : [];
  });

  const searchResults = await Promise.allSettled(searchPromises);
  for (const result of searchResults) {
    if (result.status === 'fulfilled') {
      networkSuccess = true;
      for (const id of result.value) {
        if (id && !allEntityIds.includes(id)) {
          allEntityIds.push(id);
        }
      }
    } else {
      hadError = true;
    }
  }

  if (allEntityIds.length === 0) {
    if (!networkSuccess) {
      hadError = true;
      return { error: 'NETWORK_ERROR' };
    }
    return { notFound: true };
  }

  let rawCandidates = await fetchAndParseEntities(allEntityIds, cleanTitle);

  let candidates = await evaluateCandidates(rawCandidates, cleanTitle, year, description, uploadDate, director, validCast);

  const needsComplementary = (director.length > 0 || validCast.length > 0) && 
    (candidates.length === 0 || candidates[0].score < MIN_RELIABLE_SCORE || (candidates.length >= 2 && Math.abs(candidates[0].score - candidates[1].score) < 15));

  if (needsComplementary) {
    const compEntityIds = await runDirectorCastComplementarySearch(cleanTitle, director, validCast, allEntityIds, WIKIDATA_LANGS);
    if (compEntityIds.length > 0) {
      console.log('[Lettertube] [Complementary Search] Found additional entity IDs via director/cast search:', compEntityIds);
      const newRawCands = await fetchAndParseEntities(compEntityIds, cleanTitle);
      if (newRawCands.length > 0) {
        const existingIds = new Set(rawCandidates.map(rc => rc.id));
        const filteredNewCands = newRawCands.filter(rc => !existingIds.has(rc.id));
        if (filteredNewCands.length > 0) {
          rawCandidates = rawCandidates.concat(filteredNewCands);
          candidates = await evaluateCandidates(rawCandidates, cleanTitle, year, description, uploadDate, director, cast);
        }
      }
    }
  }

  console.log('[Lettertube] All candidates evaluated and sorted for search "' + cleanTitle + '":', candidates.map(c => ({
    id: c.id,
    title: c.title,
    year: c.year,
    releaseDate: c.releaseDate ? c.releaseDate.toISOString().substring(0, 10) : 'none',
    score: Math.round(c.score * 100) / 100,
    sitelinks: c.sitelinks
  })));

  let result = null;

  if (candidates.length > 0 && candidates[0].score >= MIN_RELIABLE_SCORE) {
    const best = candidates[0];

    let suspicionTriggered = false;
    if (!year && uploadDate) {
      const upDate = new Date(uploadDate);
      const oneYearAgo = new Date();
      oneYearAgo.setMonth(oneYearAgo.getMonth() - 12);
      const isUploadedRecently = !isNaN(upDate.getTime()) && upDate >= oneYearAgo;

      if (isUploadedRecently && best.releaseDate) {
        const relDate = new Date(best.releaseDate);
        if (!isNaN(relDate.getTime())) {
          const diffMonths = (upDate.getFullYear() - relDate.getFullYear()) * 12 + (upDate.getMonth() - relDate.getMonth());
          if (diffMonths > 24) {
            suspicionTriggered = true;
            console.log('[Lettertube] Suspicion rule triggered: video uploaded recently but best candidate is released > 24 months before uploadDate (candidate release:', best.releaseDate, ', uploadDate:', uploadDate, '). Falling back to Letterboxd search.');
          }
        }
      }
    }

    if (suspicionTriggered) {
      result = buildAdvancedLetterboxdSearch(cleanTitle, year, director, cast);
      result.score = best.score;
    } else {
      if (!year && candidates.length >= 2) {
        const diff = best.score - candidates[1].score;
        const bestRelYear = best.releaseDate ? new Date(best.releaseDate).getFullYear() : null;
        const upYear = uploadDate ? new Date(uploadDate).getFullYear() : null;
        const isBestOld = bestRelYear && upYear && (upYear - bestRelYear > 5);

        if (diff < 15 || isBestOld) {
          console.log('[Lettertube] Remake/ambiguity check: diff between 1st and 2nd is ' + diff + ' (< 15) or best candidate is old (' + bestRelYear + ') for recent upload (' + upYear + ') with no year provided. Reason: fallback to Letterboxd search URL.');
          result = buildAdvancedLetterboxdSearch(cleanTitle, year, director, cast);
          result.score = best.score;
        }
      }

      if (!result) {
        const entity = best.entity;
        const claims = entity.claims || {};
        const p6127Val = extractClaimValueWithRank(claims['P6127'])[0];
        let url = null;
        if (p6127Val !== null && p6127Val !== undefined) {
          url = 'https://letterboxd.com/film/' + p6127Val + '/';
        } else {
          const p4947Val = extractClaimValueWithRank(claims['P4947'])[0];
          if (p4947Val !== null && p4947Val !== undefined) {
            url = 'https://letterboxd.com/tmdb/' + p4947Val;
          } else {
            const p345Val = extractClaimValueWithRank(claims['P345'])[0];
            if (p345Val !== null && p345Val !== undefined) {
              url = 'https://letterboxd.com/imdb/' + p345Val;
            }
          }
        }
        if (url) {
          console.log('[Lettertube] Chosen candidate:', best.title, 'Release Date:', best.releaseDate, 'URL:', url, 'Reason: highest score passing ambiguity and date checks.');
          result = { url, title: best.title, score: best.score };
        }
      }
    }
  }

  // Fallback check if no candidate met threshold (>=60)
  if (!result) {
    console.log('[Lettertube] Checking fallback for candidates below score threshold (>= ' + MIN_RELIABLE_SCORE + '). Candidates scores and details:', candidates.map(c => ({
      title: c.title,
      score: Math.round(c.score * 100) / 100,
      year: c.year,
      releaseDate: c.releaseDate ? c.releaseDate.toISOString().substring(0, 10) : 'none',
      sitelinks: c.sitelinks
    })));

    const validTitleMatchCandidate = candidates.find(c => c.score > 0);
    const isShortOrGenericTitle = cleanTitle.trim().split(/\s+/).length <= 2;

    if (validTitleMatchCandidate && (isShortOrGenericTitle || validTitleMatchCandidate.score >= 25)) {
      console.log('[Lettertube] Fallback triggered: candidate has valid title match ("' + validTitleMatchCandidate.title + '", score: ' + validTitleMatchCandidate.score + ') below threshold due to year/date difference on short or generic title ("' + cleanTitle + '"). Falling back to Letterboxd search URL.');
      console.log('[Lettertube] Term used in Letterboxd fallback:', cleanTitle);
      result = buildAdvancedLetterboxdSearch(cleanTitle, year, director, cast);
      result.score = validTitleMatchCandidate.score;
    } else {
      console.log('[Lettertube] No candidate met criteria or score threshold (>= ' + MIN_RELIABLE_SCORE + '). Reason: fallback / Letterboxd search URL fallback triggered for cleanTitle:', cleanTitle);
      console.log('[Lettertube] Term used in Letterboxd fallback:', cleanTitle);
      if (!networkSuccess || hadError) return { error: 'NETWORK_ERROR' };
      result = buildAdvancedLetterboxdSearch(cleanTitle, year, director, cast);
    }
  }

  if (!hadError && !(result && result.url && result.url.includes('/search/films/')) && !result.error) {
    try {
      await chrome.storage.session.set({ [cacheKey]: result });
    } catch (e) {
      console.error('[Lettertube] Cache write error', e);
    }
  } else {
    console.log('[Lettertube] Skipping cache write due to error or ambiguous search result URL:', result);
  }
  return result;
}

async function searchSingleCandidate(candidate, year, description, director, cast, uploadDate) {
  let res = await searchWikidata({ cleanTitle: candidate, year, description, director, cast: sanitizeCast(cast), uploadDate });
  if (res && res.url) {
    return res;
  }
  return null;
}

function cleanOriginalTitleCandidate(raw) {
  if (!raw) return '';
  let cleaned = raw;
  cleaned = cleaned.replace(/\s*[-–—]\s*(IMDb|Letterboxd|Wikipedia|Rotten Tomatoes|AllMovie|Box Office Mojo|Google|Letterboxd\s*—\s*Films)\b.*$/gi, '');
  cleaned = cleaned.replace(/\s*[-–—]\s*(IMDb|Letterboxd|Wikipedia|Rotten Tomatoes|AllMovie|Box Office Mojo|Google)\b.*$/gi, '');
  cleaned = cleaned.replace(/\s*\(\b(19\d\d|20\d\d)\b\)/g, '');
  cleaned = sanitizeSearchTerm(cleaned);
  return cleaned;
}

async function searchOriginalTitleOnWikidata(title) {
  if (!title) return null;
  console.log('[Lettertube] [Fallback Triggered] Wikidata original/English title search initiated for title:', title);
  try {
    const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(title)}&language=pt&format=json&origin=*`;
    const res = await fetch(searchUrl);
    if (!res.ok) {
      console.log('[Lettertube] [Wikidata Original Title Fallback] Search request failed.');
      return null;
    }
    const data = await res.json();
    if (!data || !data.search || !Array.isArray(data.search) || data.search.length === 0) {
      console.log('[Lettertube] [Wikidata Original Title Fallback] No entities found on Wikidata for:', title);
      return null;
    }

    const entityIds = data.search.slice(0, 5).map(item => item.id);
    const rawCands = await fetchAndParseEntities(entityIds, title);

    for (const cand of rawCands) {
      if (!isValidFilmEntity(cand.claims)) continue;

      const originalTitle = extractOriginalTitle(cand.claims);
      const englishLabel = cand.labels && cand.labels['en'] ? cand.labels['en'].value : null;

      const candidateTitle = originalTitle || englishLabel;
      if (candidateTitle) {
        const cleaned = cleanOriginalTitleCandidate(candidateTitle);
        if (cleaned && normalize(cleaned) !== normalize(title)) {
          console.log('[Lettertube] [Original Title Found] Wikidata found original/English title:', cleaned, '(Entity:', cand.id, 'Original:', originalTitle, 'English:', englishLabel, ') for search title:', title);
          return cleaned;
        }
      }
    }
  } catch (e) {
    console.error('[Lettertube] [Wikidata Original Title Fallback] Error:', e);
  }
  console.log('[Lettertube] [Wikidata Original Title Fallback] No valid different original/English title found for:', title);
  return null;
}

async function resolveLetterboxdSearchPage(searchUrl, cleanTitle, year, director = []) {
  console.log('[Lettertube] [Fallback Triggered] Letterboxd search page fetch fallback initiated for URL:', searchUrl);
  try {
    const res = await fetch(searchUrl);
    if (!res.ok) {
      console.log('[Lettertube] [Letterboxd Search Page Fallback] Fetch failed with status:', res.status);
      return null;
    }
    const html = await res.text();

    const filmLinksRegex = /href="\/film\/([^\/]+)\/"([^>]*)>([\s\S]*?)<\/a>/gi;
    let match;
    const films = [];
    const seenSlugs = new Set();

    while ((match = filmLinksRegex.exec(html)) !== null) {
      const slug = match[1];
      const innerHtml = match[3];
      const linkTitle = innerHtml.replace(/<[^>]+>/g, '').trim();

      if (slug && !seenSlugs.has(slug)) {
        seenSlugs.add(slug);
        
        const slugIndex = match.index;
        const snippet = html.substring(Math.max(0, slugIndex - 300), Math.min(html.length, slugIndex + 1500));
        
        let filmYear = null;
        const yearMatch = snippet.match(/\b(19\d\d|20\d\d)\b/);
        if (yearMatch) {
          filmYear = yearMatch[1];
        }

        films.push({
          slug,
          url: `https://letterboxd.com/film/${slug}/`,
          title: linkTitle,
          year: filmYear,
          snippet
        });
      }
    }

    console.log('[Lettertube] [Letterboxd Search Page Fallback] Extracted films from search page:', films.map(f => ({ title: f.title, year: f.year, url: f.url })));

    if (films.length === 1) {
      const chosenUrl = films[0].url;
      console.log('[Lettertube] [Final URL Chosen] Single clear film found in search results. Chosen URL:', chosenUrl, 'Title:', films[0].title);
      return {
        url: chosenUrl,
        title: films[0].title,
        score: 0,
        reason: `Chosen URL: ${chosenUrl} - Reason: Single clear film found on Letterboxd search page.`
      };
    }

    if (films.length > 1) {
      const targetNormTitle = normalize(cleanTitle);
      
      for (const film of films) {
        const filmNormTitle = normalize(film.title);
        const titleMatches = (filmNormTitle === targetNormTitle || filmNormTitle.includes(targetNormTitle) || targetNormTitle.includes(filmNormTitle));
        
        let yearMatches = true;
        if (year && film.year) {
          yearMatches = (parseInt(film.year) === parseInt(year));
        }

        let directorMatches = true;
        if (director && Array.isArray(director) && director.length > 0 && director[0]) {
          const normDir = normalize(director[0]);
          const normSnippet = normalize(film.snippet);
          directorMatches = normSnippet.includes(normDir);
        }

        if (titleMatches && yearMatches && (directorMatches || !director || director.length === 0 || !director[0])) {
          const chosenUrl = film.url;
          console.log('[Lettertube] [Final URL Chosen] Exact/strong match found among Letterboxd search results. Chosen URL:', chosenUrl, 'Title:', film.title);
          return {
            url: chosenUrl,
            title: film.title,
            score: 0,
            reason: `Chosen URL: ${chosenUrl} - Reason: Exact match of title/year/director found among Letterboxd search results.`
          };
        }
      }

      const exactTitleMatches = films.filter(f => normalize(f.title) === targetNormTitle);
      if (exactTitleMatches.length === 1) {
        const chosenUrl = exactTitleMatches[0].url;
        console.log('[Lettertube] [Final URL Chosen] Single exact title match found among search results. Chosen URL:', chosenUrl, 'Title:', exactTitleMatches[0].title);
        return {
          url: chosenUrl,
          title: exactTitleMatches[0].title,
          score: 0,
          reason: `Chosen URL: ${chosenUrl} - Reason: Single exact title match found among Letterboxd search results.`
        };
      }
    }

    console.log('[Lettertube] [Letterboxd Search Page Fallback] No single clear film or exact match determined from search page.');
  } catch (e) {
    console.error('[Lettertube] [Letterboxd Search Page Fallback] Error fetching/parsing search page:', e);
  }
  return null;
}

async function performMovieSearch(params) {
  const { candidates = [], fullCleanTitle = '', year = null, description = '', director = [], cast = [], uploadDate = null, rawTitle = '', retryOriginalTitle = false } = params;
  const validCast = sanitizeCast(cast);

  let finalResult = null;
  let fallbackResult = null;

  for (const candidate of candidates) {
    console.log('[Lettertube] Background testing candidate:', candidate);
    const match = await searchSingleCandidate(candidate, year, description, director, validCast, uploadDate);
    if (match && match.url) {
      console.log('[Lettertube] Background found result for candidate:', candidate, match);
      const isDirectUrl = !match.url.includes('/search/films/');
      const reachesThreshold = (match.score >= 70 || candidate === candidates[0]);

      if (isDirectUrl && reachesThreshold) {
        const reason = `Chosen URL: ${match.url} - Reason: strong direct match achieved for candidate "${candidate}" passing score threshold and year/date criteria.`;
        console.log('[Lettertube]', reason);
        match.reason = reason;
        finalResult = match;
        break;
      } else if (!isDirectUrl) {
        console.log('[Lettertube] Candidate returned search URL ("/search/films/..."), storing as fallback and continuing candidate loop:', match.url);
        if (!fallbackResult) {
          const reason = `Fallback search URL: ${match.url} - Reason: search URL for candidate "${candidate}".`;
          match.reason = reason;
          fallbackResult = match;
        }
      } else {
        if (!fallbackResult) {
          fallbackResult = match;
        }
      }
    }
  }

  if (!finalResult && fallbackResult) {
    console.log('[Lettertube] No direct reliable URL broke the loop, using stored fallback result:', fallbackResult);
    finalResult = fallbackResult;
  }

  const fallbackTerm = sanitizeSearchTerm(fullCleanTitle || (candidates.length > 0 ? candidates[0] : ''));
  if (!finalResult && fallbackTerm) {
    console.log('[Lettertube] Final candidates list:', candidates);
    console.log('[Lettertube] Term used in Letterboxd fallback:', fallbackTerm);
    finalResult = buildAdvancedLetterboxdSearch(fallbackTerm, year, director, validCast);
  }

  if (finalResult && finalResult.url && finalResult.url.includes('/search/films/') && !retryOriginalTitle) {
    const titleToSearch = fullCleanTitle || (candidates.length > 0 ? candidates[0] : rawTitle);
    console.log('[Lettertube] Search resolved to listing URL. Verifying Letterboxd search/autocomplete first with original title:', titleToSearch);
    
    const searchPageResult = await resolveLetterboxdSearchPage(
      finalResult.url, 
      titleToSearch, 
      year, 
      director
    );
    
    if (searchPageResult && searchPageResult.url && !searchPageResult.url.includes('/search/films/')) {
      console.log('[Lettertube] Letterboxd search page inspection successfully resolved direct film URL:', searchPageResult.url);
      finalResult = searchPageResult;
    } else {
      console.log('[Lettertube] Advanced search returned no results. Performing immediate fallback to simple title search.');
      const simpleSearchObj = buildAdvancedLetterboxdSearch(titleToSearch, null, [], [], false);
      const simpleSearchPageResult = await resolveLetterboxdSearchPage(
        simpleSearchObj.url,
        titleToSearch,
        null,
        []
      );
      if (simpleSearchPageResult && simpleSearchPageResult.url && !simpleSearchPageResult.url.includes('/search/films/')) {
        console.log('[Lettertube] Simple title search successfully resolved direct film URL:', simpleSearchPageResult.url);
        finalResult = simpleSearchPageResult;
      } else {
        console.log('[Lettertube] Simple title search did not return direct match. Attempting original title search on Wikidata (retry 1/1).');
        const originalTitle = await searchOriginalTitleOnWikidata(titleToSearch);

        if (originalTitle && normalize(originalTitle) !== normalize(titleToSearch)) {
          console.log('[Lettertube] Found different original title from Wikidata:', originalTitle, '(current was:', titleToSearch, '). Retrying Lettertube resolution once with original title.');
          
          const newCandidates = [originalTitle, ...candidates.filter(c => normalize(c) !== normalize(originalTitle))];
          
          const retryResult = await performMovieSearch({
            candidates: newCandidates,
            fullCleanTitle: originalTitle,
            year,
            description,
            director,
            cast: validCast,
            uploadDate,
            rawTitle,
            retryOriginalTitle: true
          });

          if (retryResult && retryResult.url) {
            finalResult = retryResult;
          }
        } else {
          console.log('[Lettertube] No different original title found or same as current. Keeping original listing result.');
        }
      }
    }
  }

  if (finalResult && finalResult.url && finalResult.url.includes('/search/films/')) {
    const searchPageResult = await resolveLetterboxdSearchPage(
      finalResult.url, 
      fullCleanTitle || (candidates.length > 0 ? candidates[0] : rawTitle), 
      year, 
      director
    );
    if (searchPageResult && searchPageResult.url && !searchPageResult.url.includes('/search/films/')) {
      finalResult = searchPageResult;
    }
  }

  return finalResult;
}

chrome.runtime.onInstalled.addListener(() => {
  console.log('[Lettertube] Extension installed or updated, removing legacy tmdbApiKey.');
  chrome.storage.local.remove(['tmdbApiKey'], () => {
    if (chrome.runtime.lastError) {
      console.error('[Lettertube] Error removing tmdbApiKey:', chrome.runtime.lastError);
    }
  });
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'searchMovie') {
    const { candidates = [], fullCleanTitle = '', year = null, description = '', director = [], cast = [], uploadDate = null, rawTitle = '' } = request;
    const validCast = sanitizeCast(cast);
    console.log('[Lettertube] searchMovie received -> rawTitle:', rawTitle, 'mainTitle:', fullCleanTitle, 'year:', year, 'director:', director, 'cast:', validCast, 'candidatos finais:', candidates);
    (async () => {
      try {
        const finalResult = await performMovieSearch({
          candidates,
          fullCleanTitle,
          year,
          description,
          director,
          cast: validCast,
          uploadDate,
          rawTitle,
          retryOriginalTitle: false
        });

        sendResponse(finalResult || { notFound: true });
      } catch (err) {
        console.error('[Lettertube] Background searchMovie error:', err);
        sendResponse({ error: err.message });
      }
    })();
    return true;
  }
});

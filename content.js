async function extractGameInfo() {
  const currentDomain = window.location.hostname;
  const currentPath = window.location.pathname;
  
  if (currentDomain.includes('store.steampowered.com')) {
    await extractSteamInfo();
  } else if (currentDomain.includes('opencritic.com') && currentPath.startsWith('/game/')) {
    await extractOpenCriticInfo();
  } else if (currentDomain.includes('protondb.com')) {
    await extractProtonDBInfo();
  } else if (currentDomain.includes('humblebundle.com')) {
    extractHumbleChoice();
  }
}

async function extractSteamInfo() {
  const gameName = document.getElementById('appHubAppName')?.textContent;
  if (!gameName) {
    return;
  }

  const steamPage = removeURLQueryAndFragment(window.location.href);
  const steamAppId = getSteamAppIdFromURL(steamPage);

  const scoreRegex = /(\d+)%/;
  const userReviewsAnchors = document.querySelectorAll('#userReviews a[data-tooltip-html]');
  let scores = [];
  for (const anchor of userReviewsAnchors) {
    const tooltip = anchor.getAttribute('data-tooltip-html');
    const found = tooltip.match(scoreRegex);
    if (found.length >= 2) {
      scores.push(found[1]);
    }
  }
  if (scores.length === 1) {
    // assume no Recent Reviews
    scores.splice(0, 0, '--');
  }

  const steamDeckResultsEl = await observeQuerySelector('div[data-featuretarget=deck-verified-results] span');
  const steamDeckResults = steamDeckResultsEl?.textContent || '';
  let steamDeck;
  if (steamDeckResults.includes('Verified')) {
    steamDeck = '✅ Verified';
  } else if (steamDeckResults.includes('Playable')) {
    steamDeck = '🟨 Playable';
  } else if (steamDeckResults.includes('Unsupported')) {
    steamDeck = '❌ Unsupported';
  } else {
    steamDeck = '❓ Unknown';
  }

  const platformsEl = document.querySelector('.game_area_purchase_platform');
  let platforms = [];
  if (platformsEl?.querySelector('.win')) {
    platforms.push('Win');
  }
  if (platformsEl?.querySelector('.mac')) {
    platforms.push('Mac');
  }
  if (platformsEl?.querySelector('.linux')) {
    platforms.push('Linux');
  }

  await updateStoredInfo({
    [gameName]: {
      steamPage: steamPage,
      steamAppId: steamAppId,
      steamRecentAll: scores.join(' / '),
      steamDeck: steamDeck,
      operatingSystems: platforms.join(', ')
    }
  });

  await insertStoredAlternateTitle(steamAppId, gameName);
}

async function extractOpenCriticInfo() {
  const gameName = document.querySelector('app-game-overview h1')?.textContent;
  if (!gameName) {
    return;
  }

  const scoreElement = document.querySelector('.score-orb');
  const score = scoreElement ? scoreElement.textContent.trim() : "--";
  const opencriticPage = removeURLQueryAndFragment(window.location.href);
  
  await updateStoredInfo({
    [gameName]: {
      opencriticScore: score,
      opencriticPage: opencriticPage
    }
  });

  // Handle cases where OpenCritic appends a parenthesized year to the title
  let gameNameWithYearRemoved = removeParenthesizedYearFromEnd(gameName);
  if (gameNameWithYearRemoved !== gameName) {
    await updateStoredInfo({
      [gameNameWithYearRemoved]: {
        opencriticScore: score,
        opencriticPage: opencriticPage
      }
    });
  }

  await insertStoredAlternateTitle(undefined, gameNameWithYearRemoved);
}

async function extractProtonDBInfo() {
  const gameNameEl = await observeQuerySelector('[class^=GameInfo__Title]');
  const gameName = gameNameEl?.textContent;
  if (!gameName) {
    return;
  }

  const ratingElement = await observeQuerySelector('[class^=MedalSummary]');
  const rating = ratingElement ? ratingElement.textContent : "--";
  const protonDBPage = removeURLQueryAndFragment(window.location.href);

  let formattedRating;
  if (rating == 'Platinum') {
    formattedRating = '🎖️ Platinum';
  } else if (rating == 'Gold') {
    formattedRating = '🟨 Gold';
  } else if (rating == 'Silver') {
    formattedRating = '⬜ Silver';
  } else if (rating == 'Bronze') {
    formattedRating = '🟫 Bronze';
  } else if (rating == 'Borked') {
    formattedRating = '🟥 Borked';
  } else if (rating == 'Native') {
    formattedRating = '✅ Native';
  } else {
    formattedRating = '🕙 Awaiting Reports';
  }
  
  await updateStoredInfo({
    [gameName]: {
      protonDBRating: formattedRating,
      protonDBPage: protonDBPage
    }
  });

  const steamAppId = getSteamAppIdFromURL(protonDBPage);
  if (steamAppId) {
    await insertStoredAlternateTitle(steamAppId, gameName);
  }
}

function extractHumbleChoice() {
  const rows = parseFlightRows(readNextFlightPayload());

  let products;
  for (const row of rows.values()) {
    if (!row.includes('"subscriptionProducts"')) {
      continue;
    }
    try {
      products = findProperty(JSON.parse(row), 'subscriptionProducts');
    } catch {
      continue;
    }
    if (products) {
      break;
    }
  }

  if (!products) {
    log('No Humble Choice data found on this page');
    return;
  }
  log('Humble Choice products:', products);

  const gameInfo = createGamesAndOrderObjectFromHumble(products, rows);
  updateStoredInfo(gameInfo);
}

// Next.js inlines its React Server Components payload as
// `self.__next_f.push([1, chunk])` scripts. Content scripts can't read the
// page's `self.__next_f`, so collect the chunks from the DOM instead.
function readNextFlightPayload() {
  const prefix = 'self.__next_f.push(';
  let payload = '';
  for (const script of document.querySelectorAll('script:not([src])')) {
    const text = script.textContent;
    if (!text.startsWith(prefix)) {
      continue;
    }
    const [type, chunk] = JSON.parse(text.slice(prefix.length, text.lastIndexOf(')')));
    if (type === 1) {
      payload += chunk;
    }
  }
  return payload;
}

// Rows are `<id>:<json>\n`, or `<id>:T<hex length>,<text>` with no terminator,
// where the length counts UTF-8 bytes.
function parseFlightRows(payload) {
  const bytes = new TextEncoder().encode(payload);
  const decoder = new TextDecoder();
  const rows = new Map();
  let pos = 0;
  while (pos < bytes.length) {
    const colon = bytes.indexOf(0x3a /* : */, pos);
    if (colon === -1) {
      break;
    }
    const id = decoder.decode(bytes.subarray(pos, colon));
    if (bytes[colon + 1] === 0x54 /* T */) {
      const comma = bytes.indexOf(0x2c /* , */, colon);
      const length = parseInt(decoder.decode(bytes.subarray(colon + 2, comma)), 16);
      pos = comma + 1 + length;
      rows.set(id, decoder.decode(bytes.subarray(comma + 1, pos)));
    } else {
      let newline = bytes.indexOf(0x0a /* \n */, colon);
      if (newline === -1) {
        newline = bytes.length;
      }
      rows.set(id, decoder.decode(bytes.subarray(colon + 1, newline)));
      pos = newline + 1;
    }
  }
  return rows;
}

function resolveFlightString(value, rows) {
  if (typeof value !== 'string') {
    return undefined;
  }
  if (value.startsWith('$$')) {
    return value.slice(1);
  }
  if (value.startsWith('$')) {
    return rows.get(value.slice(1));
  }
  return value;
}

function findProperty(value, key) {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  if (Object.hasOwn(value, key)) {
    return value[key];
  }
  for (const child of Object.values(value)) {
    const found = findProperty(child, key);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function createGamesAndOrderObjectFromHumble(products, flightRows) {
  let result = {};
  let displayOrder = [];
  for (const product of products) {
    // Detect as a game if there are any OS platforms or if delivered via Steam
    const isGame = (Array.isArray(product['platforms']) && product['platforms'].length > 0) ||
      product['deliveryMethods']?.includes('steam');
    if (!isGame) {
      continue;
    }

    const title = product['title'];
    displayOrder.push(title);
    result[title] = {};

    const description = resolveFlightString(product['description'], flightRows);
    const steamAppId = getSteamAppIdFromHumbleDescription(description);
    if (steamAppId) {
      result[title]['steamAppId'] = steamAppId;
      log('Found steamAppId ' + steamAppId);
    }
  }

  result['__gameDisplayOrder__'] = displayOrder;
  log('Game display order:', result['__gameDisplayOrder__']);

  return result;
}

// Descriptions copied from Steam embed media hosted under the game's app ID.
// Ignore descriptions that mix media from several apps.
function getSteamAppIdFromHumbleDescription(html) {
  if (!html) {
    return undefined;
  }
  const regex = /steamstatic\.com\/(?:store_item_assets\/)?steam\/apps\/(\d+)\//g;
  const ids = new Set(Array.from(html.matchAll(regex), (match) => match[1]));
  if (ids.size !== 1) {
    return undefined;
  }
  return parseInt([...ids][0]);
}

function getSteamAppIdFromURL(urlString) {
  let url = new URL(urlString);
  if (url.host === 'store.steampowered.com' || url.host === 'www.protondb.com') {
    if (url.pathname.startsWith('/app/')) {
      let split = url.pathname.split('/');
      let id = parseInt(split[2]);
      if (!isNaN(id)) {
        return id;
      }
    }
  }
  return undefined;
}

async function updateStoredInfo(gameInfo) {
  const stored = await browser.storage.local.get({'knownInfo': {}});
  
  log('Known info before update:', JSON.stringify(stored.knownInfo));
  updateKnownInfo(stored.knownInfo, gameInfo);
  log('Known info after update:', JSON.stringify(stored.knownInfo));
      
  await browser.storage.local.set({knownInfo: stored.knownInfo});
}

function updateKnownInfo(knownInfo, gameInfo) {
  log("Updating document with:", gameInfo);

  for (let key in gameInfo) {
    if (key == '__gameDisplayOrder__') {
      knownInfo[key] = gameInfo[key];
    } else if (gameInfo.hasOwnProperty(key)) {
      // Merge in the new info, per game
      knownInfo[key] = {...knownInfo[key], ...gameInfo[key]};
      log(`Updating game ${key} with:`, knownInfo[key]);
    }
  }
}

async function insertStoredAlternateTitle(steamAppId, gameName) {
  // Associate with Humble game that uses different title formatting,
  // e.g. Roman numeral "II" instead of "2" (matched by Steam app ID),
  // or "Example: The Game" vs "Example The Game" (matched by loose title).
  //
  // Note: This association only works if the Humble Choice page was visited first,
  // and the current monthly games are known to this extension.
  // This is to avoid linear scan of *all* historical titles stored in extension storage.

  const stored = await browser.storage.local.get({'knownInfo': {}});
  if (!stored.knownInfo['__gameDisplayOrder__']) {
    return;
  }

  const gameKey = looseTitleKey(gameName);
  for (const humbleTitle of stored.knownInfo['__gameDisplayOrder__']) {
    const info = stored.knownInfo[humbleTitle];
    if (humbleTitle === gameName || !info) {
      continue;
    }
    if ((steamAppId && info['steamAppId'] === steamAppId) || looseTitleKey(humbleTitle) === gameKey) {
      let altTitles = info['altTitles'] || [];
      if (!altTitles.includes(gameName)) {
        altTitles.push(gameName);
        await updateStoredInfo({
          [humbleTitle]: {
            altTitles: altTitles
          }
        });
      }
    }
  }
}
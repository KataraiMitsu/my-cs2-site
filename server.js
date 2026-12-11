const express = require('express');
const session = require('express-session');
const passport = require('passport');
const SteamStrategy = require('passport-steam').Strategy;
const https = require('https');
const zlib = require('zlib');

const app = express();

let paintIndexDB = {};

const fs = require('fs');
const path = require('path');

function loadPaintDatabase() {
    try {
        const filePath = path.join(__dirname, 'skins.json');
        if (!fs.existsSync(filePath)) {
            return console.log('Файл skins.json не найден в папке steam');
        }
        const list = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        list.forEach(item => {
            if (item.name && item.paint_index) {
                const clean = item.name.toLowerCase().trim();
                if (!paintIndexDB[clean]) paintIndexDB[clean] = item.paint_index;
            }
        });
        console.log('БАЗА ЗАГРУЖЕНА ИЗ ФАЙЛА! Скинов в словаре:', Object.keys(paintIndexDB).length);
    } catch (e) {
        console.log('Ошибка чтения файла skins.json:', e.message);
    }
}
function fetchSteamProfile(steamId) {
    return new Promise((resolve) => {
        const options = {
            hostname: 'steamcommunity.com',
            path: `/profiles/${steamId}/?xml=1`,
            method: 'GET',
            family: 4,
            headers: { 'User-Agent': 'Mozilla/5.0' }
        };
        const req = https.request(options, (res) => {
            let xml = '';
            res.on('data', chunk => xml += chunk);
            res.on('end', () => {
                const nameMatch = xml.match(/<steamID><!\[CDATA\[(.*?)\]\]><\/steamID>/);
                const avatarMatch = xml.match(/<avatarFull><!\[CDATA\[(.*?)\]\]><\/avatarFull>/);
                resolve({
                    nickname: nameMatch ? nameMatch.at(1) : steamId,
                    avatar: avatarMatch ? avatarMatch.at(1) : ''
                });
            });
        });
        req.on('error', () => resolve({ nickname: steamId, avatar: '' }));
        req.end();
    });
}
loadPaintDatabase();
app.use(session({
    secret: 'moy_sekretniy_klyuch_12345',
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true }
}));

app.use(passport.initialize());
app.use(passport.session());

    const SITE_URL = process.env.SITE_URL || 'http://localhost:3000';
passport.use(new SteamStrategy({
    returnURL: `${SITE_URL}/auth/steam/return`,
    realm: `${SITE_URL}/`,
    profile: false
}, (identifier, profile, done) => {
    const steamId = identifier.split('/').pop();
    return done(null, { steamId });
}));

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

app.get('/auth/steam', passport.authenticate('steam'));
app.get('/auth/steam/return', 
    passport.authenticate('steam', { failureRedirect: '/' }),
    (req, res) => res.redirect('/')
);

app.get('/logout', (req, res) => {
    req.logout(() => res.redirect('/'));
});

function parseRarity(tags) {
    if (!tags) return 'milspec';
    const rTag = tags.find(t => t.category === 'Rarity');
    if (!rTag) return 'milspec';
    const name = rTag.internal_name || '';
    if (name.includes('Ancient_Weapon') || name.includes('Ancient')) return 'covert';
    if (name.includes('Legendary_Weapon') || name.includes('Legendary')) return 'classified';
    if (name.includes('Mythical_Weapon') || name.includes('Mythical')) return 'restricted';
    if (name.includes('Rare_Weapon') || name.includes('Rare')) return 'milspec';
    if (name.includes('Uncommon_Weapon')) return 'industrial';
    if (name.includes('Common_Weapon')) return 'consumer';
    return 'milspec';
}

function parseWear(tags) {
    if (!tags) return '';
    const wTag = tags.find(t => t.category === 'Exterior');
    if (!wTag) return '';
    const map = {
        'WearCategory0': 'Factory New',
        'WearCategory1': 'Minimal Wear',
        'WearCategory2': 'Field-Tested',
        'WearCategory3': 'Well-Worn',
        'WearCategory4': 'Battle-Scarred'
    };
    return map[wTag.internal_name] || '';
}

function parseStickers(descriptions) {
    if (!descriptions) return [];
    const stickerBlock = descriptions.find(d => d.value && (d.value.includes('sticker_info') || d.value.includes('patch_info')));
    if (!stickerBlock) return [];
    
    const isPatch = stickerBlock.value.includes('patch_info');
    const wearMatches = [...stickerBlock.value.matchAll(/(?:Sticker Wear|Степень износа наклейки):\s*([\d.]+)%?/gi)];
    const imgs = [...stickerBlock.value.matchAll(/<img[^>]+src="([^"]+)"[^>]*title="([^"]+)"/g)];

    if (imgs.length > 0) {
        return imgs.map((m, idx) => {
            const imgSrc = m.at(1) || '';
            const rawTitle = m.at(2) || '';
          const cleanTitle = rawTitle
              .replace(/^Наклейка:\s*|^Нашивка:\s*|^Sticker:\s*|^Patch:\s*/i, '')
              .replace(/^Sticker\s*\|\s*|^Patch\s*\|\s*/i, '')
              .trim();
          const wMatch = wearMatches.at(idx);
          const rawWear = wMatch ? parseFloat(wMatch.at(1)) : 0;
          const remainPercent = Math.max(0, Math.round((100 - rawWear) * 10) / 10);
          return {
              name: (isPatch ? 'Patch | ' : 'Sticker | ') + cleanTitle,
              img: imgSrc,
              wear: remainPercent + '%'
          };
        });
    }
    return [];
}

function fetchInventoryJson(steamId) {
    const p = ['https://', 'steamcommunity.com', '/inventory/', steamId, '/730/2?l=english&count=1000'];
    const targetUrl = p.join('');
    const sources = [
        targetUrl,
        ['https://', 'corsproxy.io', '/?url=', encodeURIComponent(targetUrl)].join(''),
        ['https://', 'api.allorigins.win', '/raw?url=', encodeURIComponent(targetUrl)].join('')
    ];

    return new Promise(async (resolve, reject) => {
        let lastCode = 500;
        for (const url of sources) {
            try {
                const resData = await new Promise((resOk) => {
                    https.get(url, {
                        family: 4,
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/130.0',
                            'Accept': 'application/json'
                        }
                    }, (r) => {
                        let body = '';
                        r.on('data', c => body += c);
                        r.on('end', () => resOk({ code: r.statusCode, body }));
                    }).on('error', () => resOk({ code: 500, body: '' }));
                });

                if (resData.code === 200 && resData.body) {
                    const parsed = JSON.parse(resData.body);
                    if (parsed && (parsed.assets || parsed.descriptions)) {
                        return resolve(parsed);
                    }
                }
                lastCode = resData.code || lastCode;
            } catch (e) {}
        }
        reject(lastCode);
    });
}

app.all('/api/inventory', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'NOT_LOGGED_IN' });

    try {
        const data = (req.body && req.body.rawInventory) ? req.body.rawInventory : await fetchInventoryJson(req.user.steamId);
        if (!data || !data.assets || !data.descriptions) {
            return res.status(400).json({ error: 'Инвентарь закрыт или пуст' });
        }

        const descMap = {};
        data.descriptions.forEach(d => {
            descMap[`${d.classid}_${d.instanceid}`] = d;
        });

        const propMap = {};
        if (data.asset_properties) {
            data.asset_properties.forEach(ap => {
                let floatVal = null, seedVal = null, paintVal = null;
                (ap.asset_properties || []).forEach(p => {
                    if (p.float_value !== undefined) floatVal = Number(p.float_value).toFixed(9);
                    if (p.int_value !== undefined && p.propertyid === 1) seedVal = p.int_value;
                    if (p.int_value !== undefined && p.propertyid === 3) paintVal = p.int_value;
                });
                propMap[ap.assetid] = { float: floatVal, seed: seedVal, paintIndex: paintVal };
            });
        }

        const items = [];
        data.assets.forEach(asset => {
            const desc = descMap[`${asset.classid}_${asset.instanceid}`];
            if (!desc || desc.tradable !== 1) return;

            const tags = desc.tags || [];
            const typeTag = tags.find(t => t.category === 'Type')?.internal_name || '';
            if (['CSGO_Type_WeaponCase', 'CSGO_Type_Tool', 'CSGO_Type_Spray'].includes(typeTag)) return;

            const props = propMap[asset.assetid] || {};
            const cleanName = desc.market_hash_name.replace(/\s*\((Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)$/, '');
            const isSouvenir = desc.market_hash_name.startsWith('Souvenir ');
            const rarity = isSouvenir ? 'souvenir' : parseRarity(tags);
            const wearShort = parseWear(tags);
            const stickers = parseStickers(desc.descriptions);

            if (typeTag === 'Type_CustomPlayer') {
                const isCT = tags.some(t => t.internal_name === 'Team_CT');
                items.push({ name: cleanName, rarity, type: 'agent', side: isCT ? 'ct' : 't', stickers, fallbackIcon: desc.icon_url });
            } else if (typeTag === 'CSGO_Type_MusicKit') {
                items.push({ name: cleanName, rarity: 'medal', type: 'medal', subtype: 'media', stickers: [] });
            } else if (typeTag === 'CSGO_Type_Collectible') {
                items.push({ name: cleanName, rarity: 'medal', type: 'medal', subtype: 'misc', stickers: [] });
            } else {
                items.push({
                    name: cleanName,
                    rarity,
                    wearShort,
                    float: props.float || '',
                    seed: props.seed || '',
                    paintIndex: props.paintIndex || paintIndexDB[cleanName.replace(/^StatTrak™\s+|^Souvenir\s+/i, '').toLowerCase().trim()] || '',
                    stickers,
                    fallbackIcon: desc.icon_url
                });
            }
        });

        const profileInfo = await fetchSteamProfile(req.user.steamId);
        res.json({ steamId: req.user.steamId, nickname: profileInfo.nickname, avatar: profileInfo.avatar, items });

    } catch (errCode) {
        res.status(typeof errCode === 'number' ? errCode : 500).json({ error: `Steam вернул код ${errCode}` });
    }
});

app.get('/img', (req, res) => {
    const targetUrl = req.query.url;
    if (!targetUrl || !targetUrl.startsWith('https://')) return res.status(400).end();

    const fetchImg = (url, redirects = 0) => {
        if (redirects > 3) return res.status(500).end();
        https.get(url, { family: 4, headers: { 'User-Agent': 'Mozilla/5.0' } }, (imgRes) => {
            if (imgRes.statusCode >= 300 && imgRes.statusCode < 400 && imgRes.headers.location) {
                return fetchImg(imgRes.headers.location, redirects + 1);
            }
            if (imgRes.statusCode !== 200) return res.status(imgRes.statusCode).end();
            res.setHeader('Content-Type', targetUrl.endsWith('.json') ? 'application/json; charset=utf-8' : (imgRes.headers['content-type'] || 'image/png'));
            res.setHeader('Cache-Control', 'public, max-age=86400');
            imgRes.pipe(res);
        }).on('error', () => res.status(500).end());
    };
    fetchImg(targetUrl);
});
const PRICES_FILE = path.join(__dirname, 'prices_cache.json');
let priceCache = {};
try {
    if (fs.existsSync(PRICES_FILE)) {
        priceCache = JSON.parse(fs.readFileSync(PRICES_FILE, 'utf8'));
    }
} catch (e) {}

// Курсы валют за 1 USD (обновляются автоматически при старте сервера)
let usdRates = { USD: 1, RUB: 85, EUR: 0.92, UAH: 41.5, KZT: 495, CNY: 7.25 };

function loadCurrencyRates() {
    https.get('https://cbr-xml-daily.ru', { family: 4 }, (res) => {
        if (res.statusCode !== 200) return;
        let raw = '';
        res.on('data', chunk => raw += chunk);
        res.on('end', () => {
            try {
                const data = JSON.parse(raw);
                if (data.Valute && data.Valute.USD) {
                    const rubPerUsd = data.Valute.USD.Value;
                    usdRates.RUB = rubPerUsd;
                    if (data.Valute.EUR) usdRates.EUR = rubPerUsd / data.Valute.EUR.Value;
                    if (data.Valute.UAH) usdRates.UAH = rubPerUsd / (data.Valute.UAH.Value / data.Valute.UAH.Nominal);
                    if (data.Valute.KZT) usdRates.KZT = rubPerUsd / (data.Valute.KZT.Value / data.Valute.KZT.Nominal);
                    if (data.Valute.CNY) usdRates.CNY = rubPerUsd / data.Valute.CNY.Value;
                    console.log('Курсы валют к USD обновлены: 1$ =', usdRates.RUB, '₽');
                }
            } catch (e) {}
        });
    }).on('error', () => {});
}
loadCurrencyRates();

let isUpdatingPrices = false;
let updateProgress = { done: 0, total: 0 };

function fetchSingleSteamPrice(marketName) {
    return new Promise((resolve) => {
        const encodedName = encodeURIComponent(marketName);
        const options = {
            hostname: 'steamcommunity.com',
            path: `/market/priceoverview/?appid=730&currency=1&market_hash_name=${encodedName}`,
            method: 'GET',
            family: 4,
            headers: { 'User-Agent': 'Mozilla/5.0' }
        };
        const mReq = https.request(options, (mRes) => {
            let body = '';
            mRes.on('data', chunk => body += chunk);
            mRes.on('end', () => {
                if (mRes.statusCode === 429) return resolve('RATE_LIMIT');
                if (mRes.statusCode !== 200) return resolve(null);
                try {
                    const data = JSON.parse(body);
                    if (data.success && (data.lowest_price || data.median_price)) {
                        const rawStr = data.lowest_price || data.median_price;
                        // Извлекаем чистое число в долларах (например, "$14.85" -> 14.85)
                        const num = parseFloat(rawStr.replace(/[^\d.]/g, ''));
                        if (!isNaN(num)) {
                            priceCache[marketName] = num;
                            return resolve(num);
                        }
                    }
                    resolve('NO_MARKET');
                } catch (e) { resolve(null); }
            });
        });
        mReq.on('error', () => resolve(null));
        mReq.end();
    });
}
app.get('/api/price', async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Не авторизован' });
    const itemName = req.query.name;
    if (!itemName) return res.status(400).json({ error: 'Нет названия' });

    console.log('Запрос цены предмета:', itemName);

    if (typeof priceCache[itemName] === 'number') {
        return res.json({ price: priceCache[itemName] });
    }

    let result = await fetchSingleSteamPrice(itemName);
    if (typeof result === 'number') {
        try { fs.writeFileSync(PRICES_FILE, JSON.stringify(priceCache, null, 2)); } catch (e) {}
        return res.json({ price: result });
    }

    console.log('Steam не вернул цену для:', itemName, 'Ответ:', result);
    res.json({ price: null });
});

app.get('/api/prices', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Не авторизован' });
    if (req.session.priceRefreshes === undefined) req.session.priceRefreshes = 8;

    res.json({
        prices: priceCache,
        rates: usdRates,
        left: req.session.priceRefreshes,
        updating: isUpdatingPrices,
        progress: updateProgress
    });
});

function fetchBulkPricesFromAggregator() {
    return new Promise((resolve) => {
        const options = {
            hostname: 'api.' + 'skinport.com',
            path: '/v1/items?app_id=730&currency=USD',
            method: 'GET',
            family: 4,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/130.0',
                'Accept': 'application/json',
                'Accept-Encoding': 'br, gzip, deflate'
            }
        };
        const req = https.request(options, (res) => {
            if (res.statusCode !== 200) {
                console.log('Skinport API ответил кодом:', res.statusCode);
                return resolve(false);
            }
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                try {
                    const buffer = Buffer.concat(chunks);
                    const enc = res.headers['content-encoding'];
                    let raw = '';
                    if (enc === 'br') raw = zlib.brotliDecompressSync(buffer).toString('utf8');
                    else if (enc === 'gzip') raw = zlib.gunzipSync(buffer).toString('utf8');
                    else if (enc === 'deflate') raw = zlib.inflateSync(buffer).toString('utf8');
                    else raw = buffer.toString('utf8');

                    const list = JSON.parse(raw);
                    if (!Array.isArray(list) || list.length === 0) return resolve(false);
                    list.forEach(item => {
                        const price = item.min_price || item.suggested_price || item.mean_price;
                        if (item.market_hash_name && typeof price === 'number') {
                            priceCache[item.market_hash_name] = price;
                        }
                    });
                    try { fs.writeFileSync(PRICES_FILE, JSON.stringify(priceCache, null, 2)); } catch (e) {}
                    resolve(true);
                } catch (e) {
                    console.log('Ошибка распаковки Skinport:', e.message);
                    resolve(false);
                }
            });
        });
        req.on('error', (err) => {
            console.log('Ошибка сети Skinport:', err.message);
            resolve(false);
        });
        req.end();
    });
}

app.post('/api/prices/refresh', express.json(), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Не авторизован' });
    if (req.session.priceRefreshes === undefined) req.session.priceRefreshes = 8;

    if (req.session.priceRefreshes <= 0) {
        return res.status(403).json({ error: 'Лимит обновлений (8 из 8) исчерпан для этой сессии', left: 0 });
    }
    if (isUpdatingPrices) {
        return res.json({ status: 'already_running', left: req.session.priceRefreshes, progress: updateProgress });
    }

    const itemsList = Array.isArray(req.body.names) ? [...new Set(req.body.names)] : [];
    if (itemsList.length === 0) return res.status(400).json({ error: 'Пустой список предметов' });

    req.session.priceRefreshes -= 1;
    const leftNow = req.session.priceRefreshes;
    isUpdatingPrices = true;
    updateProgress = { done: 0, total: itemsList.length };

    res.json({ status: 'started', left: leftNow, progress: updateProgress });

    (async () => {
        // 1. Пробуем мгновенно забрать единый прайс-лист за 1 секунду
        const bulkOk = await fetchBulkPricesFromAggregator();
        if (bulkOk) {
            updateProgress.done = itemsList.length;
            isUpdatingPrices = false;
            console.log('Все цены обновлены мгновенно за 1 секунду!');
            return;
        }

        // 2. Если агрегатор заблокирован сетью — идём по-одному напрямую через Steam
        for (let i = 0; i < itemsList.length; i++) {
            const name = itemsList.at(i);
            const result = await fetchSingleSteamPrice(name);
            updateProgress.done = i + 1;

            if (result === 'RATE_LIMIT') {
                await new Promise(r => setTimeout(r, 15000));
                await fetchSingleSteamPrice(name);
            }

            if ((i + 1) % 5 === 0) {
                try { fs.writeFileSync(PRICES_FILE, JSON.stringify(priceCache, null, 2)); } catch (e) {}
            }
            await new Promise(r => setTimeout(r, 3200));
        }
        try { fs.writeFileSync(PRICES_FILE, JSON.stringify(priceCache, null, 2)); } catch (e) {}
        isUpdatingPrices = false;
    })();
});

app.use(express.static('public'));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Сервер запущен на порту', PORT));

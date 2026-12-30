const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

// Load .env if present (zero external dependencies)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (!process.env[key]) process.env[key] = val;
    }
  }
}

const PORT = Number(process.env.PORT || 3000);
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || 'CHANGE_ME_VERIFY_TOKEN';
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
const COMMENT_REPLY_TEXT =
  process.env.COMMENT_REPLY_TEXT || 'សួស្តីបង! សូមឆែកប្រអប់សារ (Inbox) ផងបង ❤️';
const SAK_DIR = process.env.SAK_DIR || (fs.existsSync('E:\\Sak') ? 'E:\\Sak' : path.join(__dirname, 'media'));

const PAGE_CONFIG = {
  // Real Page IDs from Meta Messenger API Settings
  '1454617944401578': {
    name: 'Page Ix',
    token: process.env.PAGE_IX_TOKEN || '',
  },
  '1409069695625365': {
    name: 'Page X',
    token: process.env.PAGE_X_TOKEN || '',
  },
  '1528023730387182': {
    name: 'Page VIII',
    token: process.env.PAGE_VIII_TOKEN || '',
  },
  '110063264644620': {
    name: 'Page IV',
    token: process.env.PAGE_IV_TOKEN || '',
  },
  '825753070631802': {
    name: 'Page VII',
    token: process.env.PAGE_VII_TOKEN || '',
  },
  '353380784525481': {
    name: 'Page III',
    token: process.env.PAGE_III_TOKEN || '',
  },
  // Legacy profile IDs
  '61596747516377': {
    name: 'Page XIII',
    token: process.env.PAGE_XIII_TOKEN || '',
  },
  '61595793036960': {
    name: 'Page X (profile)',
    token: process.env.PAGE_X_TOKEN || '',
  },
  '61595895220282': {
    name: 'Page IX (profile)',
    token: process.env.PAGE_IX_TOKEN || '',
  },
  '61561364466354': {
    name: 'Page 61561364466354',
    token: process.env.PAGE_TEST_TOKEN || process.env.PAGE_XIII_TOKEN || '',
  },
};

const SAK_MEDIA = [
  { type: 'audio', filename: 'audio_2026-12-26_14-08-00.ogg', mime: 'audio/ogg' },
  { type: 'video', filename: 'IMG_4691.MP4', mime: 'video/mp4' },
  { type: 'video', filename: 'IMG_4692.MP4', mime: 'video/mp4' },
  { type: 'video', filename: 'IMG_4693.MP4', mime: 'video/mp4' },
  { type: 'video', filename: 'IMG_4694.MP4', mime: 'video/mp4' },
];

const MEDIA_MAP = new Map(SAK_MEDIA.map((m) => [m.filename, m]));

// Track users who already received the Sak media (1 time per user per Page)
const SENT_USERS_FILE = path.join(__dirname, 'sent_users.json');
const sentUsers = new Set();
try {
  if (fs.existsSync(SENT_USERS_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SENT_USERS_FILE, 'utf8'));
    if (Array.isArray(saved)) saved.forEach((k) => sentUsers.add(k));
  }
} catch (err) {
  console.warn('Could not load sent_users.json:', err.message);
}

function markUserSent(key) {
  sentUsers.add(key);
  try {
    fs.writeFileSync(SENT_USERS_FILE, JSON.stringify([...sentUsers]), 'utf8');
  } catch (err) {
    console.warn('Could not save sent_users.json:', err.message);
  }
}

function graphGet(apiPath, accessToken) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'graph.facebook.com',
        path: `/v21.0${apiPath}${apiPath.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(accessToken)}`,
        method: 'GET',
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(JSON.parse(data || '{}'));
          } else {
            reject(new Error(`Graph API ${res.statusCode}: ${data}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function hasPageAlreadyReplied(pageId, pageToken, senderId) {
  try {
    const res = await graphGet(
      `/${pageId}/conversations?user_id=${encodeURIComponent(senderId)}&fields=messages.limit(10){from,attachments}`,
      pageToken
    );
    const conv = res.data && res.data[0];
    if (!conv || !conv.messages || !Array.isArray(conv.messages.data)) return false;
    return conv.messages.data.some(
      (m) =>
        String(m.from?.id) === String(pageId) &&
        m.attachments &&
        Array.isArray(m.attachments.data) &&
        m.attachments.data.length > 0
    );
  } catch (err) {
    console.warn(`[${pageId}] Conversation check failed:`, err.message);
    return false;
  }
}

function graphPost(apiPath, accessToken, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = https.request(
      {
        hostname: 'graph.facebook.com',
        path: `/v21.0${apiPath}?access_token=${encodeURIComponent(accessToken)}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(data);
          } else {
            reject(new Error(`Graph API ${res.statusCode}: ${data}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function handleComment(pageId, page, val) {
  const commentId = val.comment_id;
  if (!commentId) return;
  if (!page.token) {
    console.warn(`[${page.name}] Missing access token — skipping comment ${commentId}`);
    return;
  }
  await graphPost(`/${commentId}/comments`, page.token, {
    message: COMMENT_REPLY_TEXT,
  });
  console.log(`[${page.name}] Replied to comment ${commentId}`);
}

async function handleMessage(pageId, page, senderId) {
  if (!page.token) {
    console.warn(`[${page.name}] Missing access token — skipping message to ${senderId}`);
    return;
  }
  if (!PUBLIC_BASE_URL) {
    console.warn(`[${page.name}] Missing PUBLIC_BASE_URL in .env — cannot build media URLs`);
    return;
  }

  const userKey = `${pageId}:${senderId}`;
  if (sentUsers.has(userKey)) {
    console.log(`[${page.name}] Already sent media to ${senderId} — skipping`);
    return;
  }

  // Also check Facebook conversation history (survives Render restarts/redeploys!)
  const alreadyReplied = await hasPageAlreadyReplied(pageId, page.token, senderId);
  if (alreadyReplied) {
    markUserSent(userKey);
    console.log(`[${page.name}] Already replied to ${senderId} in FB history — skipping`);
    return;
  }

  markUserSent(userKey);

  for (const media of SAK_MEDIA) {
    const url = `${PUBLIC_BASE_URL}/media/${encodeURIComponent(media.filename)}`;
    await graphPost(`/${pageId}/messages`, page.token, {
      recipient: { id: senderId },
      message: {
        attachment: {
          type: media.type,
          payload: {
            url,
            is_reusable: true,
          },
        },
      },
    });
    console.log(`[${page.name}] Sent ${media.filename} to ${senderId}`);
  }
}

async function processWebhook(body) {
  const entries = body.entry || [];
  for (const entry of entries) {
    const pageId = String(entry.id || '');
    const page = PAGE_CONFIG[pageId];
    if (!page) continue;

    // 1) Comment events
    if (Array.isArray(entry.changes)) {
      for (const change of entry.changes) {
        const val = change.value || {};
        if (
          change.field === 'feed' &&
          val.item === 'comment' &&
          val.verb === 'add' &&
          val.from?.id !== pageId
        ) {
          handleComment(pageId, page, val).catch((err) =>
            console.error(`[${page.name}] Comment reply error:`, err.message)
          );
        }
      }
    }

    // 2) Messenger events
    if (Array.isArray(entry.messaging)) {
      for (const msgEvent of entry.messaging) {
        if (msgEvent.message && !msgEvent.message.is_echo) {
          const senderId = msgEvent.sender?.id;
          if (!senderId || senderId === pageId) continue;
          handleMessage(pageId, page, senderId).catch((err) =>
            console.error(`[${page.name}] Messenger send error:`, err.message)
          );
        }
      }
    }
  }
}

const server = http.createServer((req, res) => {
  const parsed = new URL(req.url, `http://localhost:${PORT}`);

  // Health check
  if (req.method === 'GET' && parsed.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('FB Auto Reply Bot is running.');
    return;
  }

  // Serve only the 5 whitelisted files from E:\Sak
  if (req.method === 'GET' && parsed.pathname.startsWith('/media/')) {
    const filename = decodeURIComponent(parsed.pathname.slice('/media/'.length));
    const media = MEDIA_MAP.get(filename);
    if (!media) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    let filePath = path.join(SAK_DIR, media.filename);
    if (!fs.existsSync(filePath)) {
      filePath = path.join(__dirname, media.filename);
    }
    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('File missing');
      return;
    }
    const stat = fs.statSync(filePath);
    res.writeHead(200, {
      'Content-Type': media.mime,
      'Content-Length': stat.size,
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  // Meta webhook verification (GET)
  if (req.method === 'GET' && parsed.pathname === '/webhook') {
    const mode = parsed.searchParams.get('hub.mode');
    const token = parsed.searchParams.get('hub.verify_token');
    const challenge = parsed.searchParams.get('hub.challenge');
    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(challenge || '');
    } else {
      res.writeHead(403);
      res.end('Forbidden');
    }
    return;
  }

  // Meta webhook events (POST)
  if (req.method === 'POST' && parsed.pathname === '/webhook') {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('EVENT_RECEIVED');
      try {
        const json = JSON.parse(raw || '{}');
        processWebhook(json);
      } catch (err) {
        console.error('Invalid webhook JSON:', err.message);
      }
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`FB Auto Reply Bot listening on http://localhost:${PORT}`);
  console.log(`Webhook path: /webhook`);
  console.log(`Serving whitelisted media from: ${SAK_DIR}`);
});

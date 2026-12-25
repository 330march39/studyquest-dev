// sw.js

let focusTimerTimeout = null; // 集中モード専用のタイマー
let questTimerTimeouts = [];  // ★変更: クエスト用のタイマーを複数持てる配列にする

// 全通知共通のタグ名
const NOTIFICATION_TAG = 'study-quest-notification';

// ★変更: キャッシュバージョンを v5 に上げて新しいSWを適用させる
const CACHE_NAME = 'study-quest-cache-v5';

// ★修正: オフライン起動に必須のファイル（フォント・外部CDNを追加）
const urlsToCache = [
  './',
  './index.html',
  './manifest.json',
  './SQ_logo.png',
  './SQ_logo2.png',
  './SQ_logo3.png',
  './SQ_logo4.png',
  './SQ_logo5.png',
  './coin.png',
  './LINESeedJP_OTF_Rg.woff2',
  './LINESeedJP_OTF_Bd.woff2',
  'https://cdn.tailwindcss.com',
  'https://unpkg.com/lucide@latest',
  'https://cdn.jsdelivr.net/npm/chart.js',
  'https://cdnjs.cloudflare.com/ajax/libs/Sortable/1.15.0/Sortable.min.js',
  'https://unpkg.com/peerjs@1.5.2/dist/peerjs.min.js'
];

// ★追加: 1つ失敗しても全体が止まらない＆外部CDN(no-cors)対応のキャッシュ関数
const precacheUrl = async (cache, url) => {
  try {
    const isExternal = url.startsWith('http');
    const req = isExternal ? new Request(url, { mode: 'no-cors' }) : new Request(url);
    const res = await fetch(req);
    if (res && (res.status === 200 || res.type === 'opaque')) {
      await cache.put(url, res);
    }
  } catch (err) {
    console.warn('事前キャッシュをスキップ:', url, err);
  }
};

self.addEventListener('install', event => {
  console.log('SW: インストール');
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      console.log('必要なファイルを事前にキャッシュします');
      // ★修正: cache.addAll ではなく個別に保存する
      return Promise.allSettled(urlsToCache.map(url => precacheUrl(cache, url)));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  console.log('SW: 有効化');
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.filter(cacheName => cacheName !== CACHE_NAME)
                  .map(cacheName => caches.delete(cacheName))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (!event.data) return;
  const command = event.data.command || event.data.type;

  if (command === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  // --- 通知タイマー処理 ---
  if (command === 'focusTimer_start') {
    const { timeLeft, title, body } = event.data;
    if (focusTimerTimeout) clearTimeout(focusTimerTimeout);
    event.waitUntil(
      new Promise(resolve => {
        focusTimerTimeout = setTimeout(() => {
          self.registration.showNotification(title, {
            body: body,
            tag: NOTIFICATION_TAG,
            icon: 'https://placehold.co/180x180/4f46e5/ffffff?text=Q',
            renotify: true
          }).then(() => {
            focusTimerTimeout = null;
            resolve();
          });
        }, timeLeft * 1000);
      })
    );
  } else if (command === 'focusTimer_stop') {
    if (focusTimerTimeout) {
      clearTimeout(focusTimerTimeout);
      focusTimerTimeout = null;
    }
} else if (command === 'questTimer_start') {
    const { timeLeft, title, body } = event.data;
    // 既存のクエスト予約をすべてクリア
    questTimerTimeouts.forEach(id => clearTimeout(id));
    questTimerTimeouts = [];

    event.waitUntil(
      new Promise(resolve => {
        const tId = setTimeout(() => {
          self.registration.showNotification(title, {
            body: body,
            tag: NOTIFICATION_TAG,
            icon: './SQ_logo.png',
            renotify: true
          }).then(resolve);
        }, timeLeft * 1000);
        questTimerTimeouts.push(tId);
      })
    );

  // ▼▼▼ 追加: 複数の通知（休憩終了＋超過ペナルティ警告）を一括予約するコマンド ▼▼▼
  } else if (command === 'questAlerts_schedule') {
    const { alerts } = event.data; // [{ delay: 秒数, title: '...', body: '...' }, ...]
    // 既存のクエスト予約をすべてクリア
    questTimerTimeouts.forEach(id => clearTimeout(id));
    questTimerTimeouts = [];

    if (Array.isArray(alerts) && alerts.length > 0) {
      const promises = alerts.map(alert => {
        return new Promise(resolve => {
          const tId = setTimeout(() => {
            self.registration.showNotification(alert.title, {
              body: alert.body,
              tag: NOTIFICATION_TAG,
              icon: './SQ_logo.png',
              renotify: true
            }).then(resolve);
          }, alert.delay * 1000);
          questTimerTimeouts.push(tId);
        });
      });
      event.waitUntil(Promise.all(promises));
    }

  } else if (command === 'questTimer_stop') {
    // 予約されているクエスト関連の通知をすべてキャンセル
    questTimerTimeouts.forEach(id => clearTimeout(id));
    questTimerTimeouts = [];

  } else if (command === 'showQuestNotification') {
    const { title, body } = event.data;
    event.waitUntil(
      self.registration.showNotification(title, {
        body: body,
        tag: NOTIFICATION_TAG,
        icon: './SQ_logo.png',
        renotify: true
      })
    );
  }
});

// =========================================================
// オフライン・キャッシュ管理機能（完全Cache First ＋ 更新チェック対応版）
// =========================================================
self.addEventListener('fetch', event => {
  // http(s)以外・GET以外はスルー
  if (!event.request.url.startsWith('http') || event.request.method !== 'GET') {
    return;
  }

  // アップデート確認用の通信（?t=... や no-store）はキャッシュせず直接ネットへ通す
  if (event.request.url.includes('?t=') || event.request.cache === 'no-store') {
    event.respondWith(fetch(event.request));
    return;
  }

  // ① HTMLファイル（UI画面）へのアクセスの場合
  if (event.request.mode === 'navigate' || (event.request.headers.get('accept') && event.request.headers.get('accept').includes('text/html'))) {
    event.respondWith(
      caches.match(event.request, { ignoreSearch: true }).then(async cachedResponse => {
        if (cachedResponse) {
          return cachedResponse;
        }

        // URL末尾の違い（'/' と './index.html'）の保険
        const fallbackCache = await caches.match('./index.html') || await caches.match('./');
        if (fallbackCache) {
          return fallbackCache;
        }

        // キャッシュが全くない時のみネットから取得して保存
        return fetch(event.request).then(networkResponse => {
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then(cache => {
              cache.put(event.request, responseToCache);
            });
          }
          return networkResponse;
        }).catch(() => {
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        });
      })
    );
    return;
  }

  // ② 画像・JS・CSS・外部CDNは「キャッシュ優先 (Cache First)」
  event.respondWith(
    caches.match(event.request).then(response => {
      if (response) return response;

      return fetch(event.request).then(fetchRes => {
        // ★修正: 外部CDNの opaque レスポンス (status === 0) もキャッシュ対象に含める
        if (fetchRes && (fetchRes.status === 200 || fetchRes.type === 'opaque')) {
          const responseToCache = fetchRes.clone();
          caches.open(CACHE_NAME).then(cache => {
            cache.put(event.request, responseToCache);
          });
        }
        return fetchRes;
      }).catch(() => {
        console.log('オフラインのため取得スキップ:', event.request.url);
        return new Response(null, { status: 503, statusText: 'Offline' });
      });
    })
  );
});

// =========================================================
// 通知をタップしたときの処理
// =========================================================
self.addEventListener('notificationclick', function(event) {
  event.notification.close();

  const targetUrl = new URL('./index.html', self.location.href).href;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(windowClients) {
      for (let i = 0; i < windowClients.length; i++) {
        let client = windowClients[i];
        if (client.url === targetUrl || client.url === new URL('./', self.location.href).href) {
          if ('focus' in client) {
            return client.focus();
          }
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});

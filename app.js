/* ==========================================================================
   NEONMIX - SPLIT BROWSER FUNCTIONAL SCRIPT
   Modelo: cada panel carga una URL en un <iframe> normal. El control de
   volumen, velocidad y play/pause viaja por postMessage hacia el content
   script de la extensión companion, que lo aplica al <video>/<audio> real.
   La extensión también reporta el estado de vuelta (NEONMIX_VIDEO_STATE).
   ========================================================================== */

// --- State Management ---
const state = {
    urlHistory: {
        left: [],
        right: [],
        favorites: []
    },
    // Posición cruda de los controles (lo que se guarda y se restaura)
    faders: {
        volA: 80,
        volB: 80,
        crossfader: 0
    },
    playback: {
        left: 'paused',
        right: 'paused'
    },
    // Volumen final calculado (post-crossfader), 0-100, lo que se envía al frame
    volumes: {
        left: 80,
        right: 80
    },
    activePanel: 'left',
    // DJ FX
    tempo: { left: 1.0, right: 1.0 },
    time: { left: 0, right: 0 },
    duration: { left: 0, right: 0 },
    loop: { left: { active: false, start: 0 }, right: { active: false, start: 0 } },
    loopLen: 4, // segundos
    // Ecualizador (7 bandas, dB) por deck + objetivo activo
    eq: { left: [0, 0, 0, 0, 0, 0], right: [0, 0, 0, 0, 0, 0] },
    eqActive: { left: false, right: false },
    eqEnabled: true,
    eqTarget: 'both'
};

const MAX_HISTORY = 10;
const STORAGE_KEY = 'neonmix_data';
const DEFAULT_URL = 'https://www.youtube.com/';

// --- Frame references & extension link ---
// Iframe activo de cada panel
const frames = { left: null, right: null };
// True cuando la extensión ya reportó un medio controlable en ese panel
const frameControlled = { left: false, right: false };
// Estado del botón de sincronización
let syncActive = false;

// ==========================================================================
//  COMUNICACIÓN CON LA EXTENSIÓN (postMessage)
// ==========================================================================

/** Envía un comando al content script dentro del iframe del panel indicado. */
function sendToFrame(side, msg) {
    const f = frames[side];
    if (f && f.contentWindow) {
        try {
            f.contentWindow.postMessage(msg, '*');
        } catch (e) {
            /* el frame puede estar recargándose */
        }
    }
}

/** Empuja el volumen final actual de un panel hacia su frame. */
function pushVolume(side) {
    sendToFrame(side, { action: 'SET_VOLUME', value: state.volumes[side] });
}

// Escucha los reportes que envía la extensión desde cada iframe
window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data) return;

    // Identifica el panel comparando la fuente del mensaje
    let side = null;
    if (frames.left && event.source === frames.left.contentWindow) side = 'left';
    else if (frames.right && event.source === frames.right.contentWindow) side = 'right';
    if (!side) return;

    if (data.type === 'NEONMIX_VIDEO_STATE') {
        handleVideoState(side, data);
    } else if (data.type === 'NEONMIX_EQ_STATE') {
        updateEqLed(side, !!data.active);
    }
});

/** Procesa un reporte de estado de la extensión. */
function handleVideoState(side, st) {
    // Primer reporte: el medio es controlable -> marca el panel y sincroniza volumen
    if (!frameControlled[side]) {
        frameControlled[side] = true;
        showPlayerHint(side, true);
        pushVolume(side);
        if (state.eqEnabled && state.eq[side].some((g) => g !== 0)) sendEq(side);
    }

    const wasPlaying = state.playback[side] === 'playing';
    const nowPlaying = !!st.playing;

    // Posición/duración para loops y transporte
    state.time[side] = st.currentTime || 0;
    state.duration[side] = st.duration || 0;
    const lp = state.loop[side];
    if (lp.active && state.duration[side] > 0) {
        const end = Math.min(lp.start + state.loopLen, state.duration[side] - 0.1);
        if (state.time[side] >= end) {
            sendToFrame(side, { action: 'SEEK', value: lp.start });
        }
    }

    if (nowPlaying !== wasPlaying) {
        state.playback[side] = nowPlaying ? 'playing' : 'paused';
        updatePlayPauseButton(side, state.playback[side]);

        // Sincronización: replica la transición en el otro panel
        if (syncActive) {
            const other = side === 'left' ? 'right' : 'left';
            if (nowPlaying && state.playback[other] !== 'playing') {
                sendToFrame(other, { action: 'PLAY' });
            } else if (!nowPlaying && state.playback[other] === 'playing') {
                sendToFrame(other, { action: 'PAUSE' });
            }
        }
    }
}

// ==========================================================================
//  CARGA DE URLs EN LOS PANELES
// ==========================================================================

/**
 * Carga una URL en el panel como iframe normal. Con la extensión companion
 * instalada, YouTube/Spotify se incrustan correctamente y quedan controlables.
 */
function loadUrlInPanel(side, url) {
    // Reinicia el estado de control de este panel
    frameControlled[side] = false;
    showPlayerHint(side, false);
    state.playback[side] = 'paused';
    updatePlayPauseButton(side, 'paused');

    // Cancela cualquier loop activo del panel
    if (state.loop[side]) {
        state.loop[side].active = false;
        const lbtn = document.querySelector(`.dj-loop[data-side="${side}"]`);
        if (lbtn) lbtn.classList.remove('active');
    }

    const container = document.getElementById(`iframe-${side}`);
    if (!container) return;
    container.innerHTML = '';

    const iframe = document.createElement('iframe');
    iframe.src = url;
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.allowFullscreen = true;
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = 'none';
    // Al terminar de cargar, sincroniza volumen y tempo (por si la extensión ya está lista)
    iframe.addEventListener('load', () => {
        setTimeout(() => {
            pushVolume(side);
            sendToFrame(side, { action: 'SET_SPEED', value: state.tempo[side] });
            if (state.eqEnabled && state.eq[side].some((g) => g !== 0)) sendEq(side);
        }, 300);
    });

    container.appendChild(iframe);
    frames[side] = iframe;
}

// ==========================================================================
//  NAVEGACIÓN
// ==========================================================================

function setupBrowserInterface() {
    const btnHome = document.querySelectorAll('.btn-home-nav');
    const btnGo = document.querySelectorAll('.btn-go-nav');
    const btnRefresh = document.querySelectorAll('.btn-refresh-nav');
    const addressInputs = document.querySelectorAll('.address-bar');
    const btnFavorites = document.querySelectorAll('.btn-favorite');

    // Inicio: vuelve a la home de YouTube
    btnHome.forEach(btn => {
        btn.addEventListener('click', () => {
            const side = btn.dataset.side;
            document.getElementById(`address-${side}`).value = DEFAULT_URL;
            loadUrlInPanel(side, DEFAULT_URL);
            updatePlatformIndicator(side, DEFAULT_URL);
            updateFavoriteButton(side);
        });
    });

    // Navegar
    btnGo.forEach(btn => {
        btn.addEventListener('click', () => navigateBrowserSide(btn.dataset.side));
    });

    // Enter en la barra + actualización del botón de favorito al escribir
    addressInputs.forEach(input => {
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                navigateBrowserSide(input.id.includes('left') ? 'left' : 'right');
            }
        });
        input.addEventListener('input', () => {
            updateFavoriteButton(input.id.includes('left') ? 'left' : 'right');
        });
    });

    // Recargar
    btnRefresh.forEach(btn => {
        btn.addEventListener('click', () => {
            const side = btn.dataset.side;
            loadUrlInPanel(side, document.getElementById(`address-${side}`).value);
        });
    });

    // Favoritos
    btnFavorites.forEach(btn => {
        btn.addEventListener('click', () => toggleFavorite(btn.dataset.side));
    });
}

/** Resuelve la URL escrita y la carga en el panel. */
function navigateBrowserSide(side) {
    const addressInput = document.getElementById(`address-${side}`);
    let url = addressInput.value.trim();
    if (!url) return;

    // Auto-prepend de protocolo / búsqueda en YouTube si no parece URL
    if (!/^https?:\/\//i.test(url)) {
        if (url.includes('.') && !url.includes(' ')) {
            url = 'https://' + url;
        } else {
            url = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(url);
        }
    }

    // Spotify -> formato embed (más confiable para reproducción)
    if (isSpotifyUrl(url)) {
        url = convertToSpotifyEmbed(url);
    }

    addressInput.value = url;
    loadUrlInPanel(side, url);
    addToHistory(side, url);
    updatePlatformIndicator(side, url);
    updateFavoriteButton(side);
}

/** Insignia "CTRL" en la navbar del panel cuando el medio es controlable. */
function showPlayerHint(side, active) {
    const existing = document.getElementById(`api-badge-${side}`);
    if (existing) existing.remove();
    if (!active) return;

    const navbar = document.querySelector(`.browser-${side} .browser-navbar`);
    if (!navbar) return;
    const badge = document.createElement('span');
    badge.id = `api-badge-${side}`;
    badge.title = 'Control de reproducción activo (extensión detectada)';
    badge.textContent = '\u26A1 CTRL';
    badge.style.cssText = `
        font-size: 9px; font-weight: 700; letter-spacing: 0.5px;
        padding: 2px 6px; border-radius: 4px; margin-left: 2px;
        background: rgba(0,255,136,0.15); color: #00ff88;
        border: 1px solid rgba(0,255,136,0.35);
    `;
    navbar.appendChild(badge);
}

// ==========================================================================
//  PLATAFORMA (YouTube / Spotify)
// ==========================================================================

function detectPlatform(url) {
    return /spotify\.com/i.test(url) ? 'spotify' : 'youtube';
}

function updatePlatformIndicator(side, url) {
    const indicator = document.querySelector(`.platform-indicator[data-side="${side}"]`);
    if (!indicator) return;

    const platform = detectPlatform(url);
    indicator.classList.remove('spotify', 'youtube');
    indicator.classList.add(platform);

    if (platform === 'spotify') {
        indicator.innerHTML = '<i class="fa-brands fa-spotify"></i>';
        indicator.title = 'Spotify';
    } else {
        indicator.innerHTML = '<i class="fa-brands fa-youtube"></i>';
        indicator.title = 'YouTube';
    }
}

function isSpotifyUrl(url) {
    return /open\.spotify\.com\/(track|album|playlist|episode|show|artist)/i.test(url);
}

function convertToSpotifyEmbed(url) {
    if (url.includes('/embed/')) return url;
    return url.replace('open.spotify.com/', 'open.spotify.com/embed/');
}

// ==========================================================================
//  HISTORIAL Y FAVORITOS
// ==========================================================================

function addToHistory(side, url) {
    if (!url || url === 'about:blank') return;

    const history = state.urlHistory[side];
    const idx = history.indexOf(url);
    if (idx > -1) history.splice(idx, 1);
    history.unshift(url);
    if (history.length > MAX_HISTORY) history.pop();

    updateHistoryDatalist(side);
    saveToStorage();
}

function updateHistoryDatalist(side) {
    const datalist = document.getElementById(`history-${side}`);
    if (!datalist) return;
    datalist.innerHTML = '';

    state.urlHistory.favorites.forEach(url => {
        const option = document.createElement('option');
        option.value = url;
        option.label = '[FAV] ' + url;
        datalist.appendChild(option);
    });

    state.urlHistory[side].forEach(url => {
        if (!state.urlHistory.favorites.includes(url)) {
            const option = document.createElement('option');
            option.value = url;
            datalist.appendChild(option);
        }
    });
}

function toggleFavorite(side) {
    const url = document.getElementById(`address-${side}`).value.trim();
    const btn = document.querySelector(`.btn-favorite[data-side="${side}"]`);
    if (!url) return;

    const index = state.urlHistory.favorites.indexOf(url);
    if (index > -1) {
        state.urlHistory.favorites.splice(index, 1);
        btn.classList.remove('active');
        btn.innerHTML = '<i class="fa-regular fa-star"></i>';
    } else {
        state.urlHistory.favorites.push(url);
        btn.classList.add('active');
        btn.innerHTML = '<i class="fa-solid fa-star"></i>';
    }

    updateHistoryDatalist('left');
    updateHistoryDatalist('right');
    saveToStorage();
}

function updateFavoriteButton(side) {
    const url = document.getElementById(`address-${side}`).value.trim();
    const btn = document.querySelector(`.btn-favorite[data-side="${side}"]`);
    if (state.urlHistory.favorites.includes(url)) {
        btn.classList.add('active');
        btn.innerHTML = '<i class="fa-solid fa-star"></i>';
    } else {
        btn.classList.remove('active');
        btn.innerHTML = '<i class="fa-regular fa-star"></i>';
    }
}

// ==========================================================================
//  ALMACENAMIENTO LOCAL
// ==========================================================================

function loadFromStorage() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (!saved) return;
        const data = JSON.parse(saved);
        if (data.urlHistory) state.urlHistory = data.urlHistory;
        if (data.faders) state.faders = Object.assign(state.faders, data.faders);
    } catch (e) {
        console.warn('No se pudieron cargar los datos guardados:', e);
    }
}

function saveToStorage() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
            urlHistory: state.urlHistory,
            faders: state.faders
        }));
    } catch (e) {
        console.warn('No se pudieron guardar los datos:', e);
    }
}

/** Aplica las posiciones guardadas a los sliders del DOM. */
function applyFadersToSliders() {
    document.getElementById('volume-a').value = state.faders.volA;
    document.getElementById('volume-b').value = state.faders.volB;
    document.getElementById('crossfader').value = state.faders.crossfader;
}

// ==========================================================================
//  CONTROLES DE REPRODUCCIÓN
// ==========================================================================

function setupPlaybackControls() {
    document.querySelectorAll('.btn-play-pause').forEach(btn => {
        btn.addEventListener('click', () => togglePlayPause(btn.dataset.side));
    });

    const syncButton = document.querySelector('.btn-sync');
    if (syncButton) {
        syncButton.addEventListener('click', () => {
            syncActive = !syncActive;
            syncButton.classList.toggle('active', syncActive);
            if (syncActive) {
                sendToFrame('left', { action: 'PLAY' });
                sendToFrame('right', { action: 'PLAY' });
                showSyncToast('Sincronización activada \u2014 ambos canales reproducen juntos');
            } else {
                showSyncToast('Sincronización desactivada');
            }
        });
    }
}

function togglePlayPause(side) {
    const action = state.playback[side] === 'playing' ? 'PAUSE' : 'PLAY';
    const targets = syncActive ? ['left', 'right'] : [side];

    targets.forEach(s => {
        sendToFrame(s, { action });
        // Actualización optimista; los reportes de la extensión confirmarán
        state.playback[s] = action === 'PLAY' ? 'playing' : 'paused';
        updatePlayPauseButton(s, state.playback[s]);
    });
}

function updatePlayPauseButton(side, playbackState) {
    const btn = document.querySelector(`.btn-play-pause[data-side="${side}"]`);
    if (!btn) return;
    if (playbackState === 'playing') {
        btn.classList.add('playing');
        btn.innerHTML = '<i class="fa-solid fa-pause"></i>';
    } else {
        btn.classList.remove('playing');
        btn.innerHTML = '<i class="fa-solid fa-play"></i>';
    }
}

/** Notificación tipo toast para feedback de sincronización. */
function showSyncToast(msg) {
    let toast = document.getElementById('sync-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'sync-toast';
        toast.style.cssText = `
            position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
            background: rgba(10,10,20,0.92); color: #e0e0e0;
            border: 1px solid rgba(0,255,136,0.4); border-radius: 8px;
            padding: 10px 20px; font-size: 13px; font-family: Inter, sans-serif;
            z-index: 9999; backdrop-filter: blur(8px);
            transition: opacity 0.3s ease;
        `;
        document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.opacity = '1';
    clearTimeout(toast._timeout);
    toast._timeout = setTimeout(() => { toast.style.opacity = '0'; }, 2800);
}

// ==========================================================================
//  MEZCLA DE VOLUMEN (crossfader equal-power)
// ==========================================================================

function clampPct(v) {
    const n = parseFloat(v);
    if (isNaN(n)) return 0;
    return Math.max(0, Math.min(100, n));
}

function updateActualVolumes() {
    const volA = clampPct(document.getElementById('volume-a').value) / 100;
    const volB = clampPct(document.getElementById('volume-b').value) / 100;
    const xFader = parseFloat(document.getElementById('crossfader').value) || 0; // -100..100

    // Curva equal-power: en el centro cada canal queda a ~71% (sin caída de volumen percibida)
    const t = (xFader + 100) / 200; // 0 = todo A, 1 = todo B
    const mA = Math.cos(t * Math.PI / 2);
    const mB = Math.cos((1 - t) * Math.PI / 2);

    const finalVolA = Math.round(volA * mA * 100);
    const finalVolB = Math.round(volB * mB * 100);

    state.volumes.left = finalVolA;
    state.volumes.right = finalVolB;
    state.faders.volA = Math.round(volA * 100);
    state.faders.volB = Math.round(volB * 100);
    state.faders.crossfader = xFader;

    // Empuja el volumen real a cada frame vía la extensión
    pushVolume('left');
    pushVolume('right');

    document.getElementById('val-vol-a').innerText = Math.round(volA * 100) + '%';
    document.getElementById('val-vol-b').innerText = Math.round(volB * 100) + '%';

    animateVuMeter('left', finalVolA);
    animateVuMeter('right', finalVolB);
}

// ==========================================================================
//  VISUALIZADOR (VU METERS)
// ==========================================================================

function animateVuMeter(side, volume) {
    const bars = document.querySelectorAll(`.audio-visualizer[data-side="${side}"] .vu-bar`);
    bars.forEach((bar, i) => {
        const baseHeight = (volume / 100) * 18;
        const variance = Math.random() * 6 - 3;
        const barMultiplier = 1 - Math.abs(i - 2) * 0.15;

        let height = Math.max(3, (baseHeight + variance) * barMultiplier);
        if (state.playback[side] === 'playing') {
            height = Math.max(3, baseHeight * barMultiplier + Math.random() * 10);
        }
        bar.style.height = `${Math.min(20, height)}px`;
    });
}

// ==========================================================================
//  PANEL MÓVIL
// ==========================================================================

function setupMobilePanelToggle() {
    const toggleButtons = document.querySelectorAll('.btn-panel-toggle');
    const panels = document.querySelectorAll('.browser-frame-wrapper');

    toggleButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const panel = btn.dataset.panel;
            toggleButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            panels.forEach(p => p.classList.remove('active'));
            document.querySelector(panel === 'left' ? '.browser-left' : '.browser-right')
                .classList.add('active');
            state.activePanel = panel;
        });
    });

    document.querySelector('.browser-left').classList.add('active');
}

// ==========================================================================
//  ATAJOS DE TECLADO
// ==========================================================================

function setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT') return;

        switch (e.key.toLowerCase()) {
            case 'a': togglePlayPause('left'); break;
            case 'b': togglePlayPause('right'); break;
            case 'arrowleft': moveCrossfader(-10); break;
            case 'arrowright': moveCrossfader(10); break;
            case ' ':
                e.preventDefault();
                // Reproduce/pausa ambos como un solo gesto
                {
                    const action = state.playback.left === 'playing' ? 'PAUSE' : 'PLAY';
                    ['left', 'right'].forEach(s => {
                        sendToFrame(s, { action });
                        state.playback[s] = action === 'PLAY' ? 'playing' : 'paused';
                        updatePlayPauseButton(s, state.playback[s]);
                    });
                }
                break;
        }
    });
}

function moveCrossfader(delta) {
    const crossfader = document.getElementById('crossfader');
    let value = parseInt(crossfader.value) + delta;
    value = Math.max(-100, Math.min(100, value));
    crossfader.value = value;
    updateActualVolumes();
    saveToStorage();
}

// ==========================================================================
//  GUÍA DE LA EXTENSIÓN
// ==========================================================================

function setupGuideBanner() {
    const banner = document.getElementById('guide-banner');
    const closeBtn = document.getElementById('btn-close-guide');

    const isFirefox = navigator.userAgent.includes('Firefox');
    const steps = document.getElementById(isFirefox ? 'steps-firefox' : 'steps-chrome');
    if (steps) steps.style.display = 'block';

    if (closeBtn && banner) {
        closeBtn.addEventListener('click', () => {
            banner.style.display = 'none';
            try { localStorage.setItem('neonmix_banner_closed', 'true'); } catch (e) {}
        });
        try {
            if (localStorage.getItem('neonmix_banner_closed') === 'true') {
                banner.style.display = 'none';
            }
        } catch (e) {}
    }
}

// ==========================================================================
//  APAGADO DEL SERVIDOR
// ==========================================================================

function setupShutdownButton() {
    const btn = document.getElementById('btn-shutdown');
    if (!btn) return;

    btn.addEventListener('click', () => {
        if (!confirm('Deseas apagar el servidor y cerrar la ventana?')) return;

        const statusText = document.getElementById('api-status-text');
        const indicator = document.querySelector('.status-indicator');

        const markOffline = () => {
            if (statusText) statusText.innerText = 'Servidor Apagado';
            if (indicator) {
                indicator.classList.remove('online');
                indicator.style.background = '#ff3b30';
                indicator.style.boxShadow = '0 0 8px rgba(255,59,48,0.5)';
            }
            btn.disabled = true;
            btn.style.opacity = '0.3';
        };

        // Intenta cerrar la ventana. Funciona en ventanas abiertas como app
        // (chrome --app=...). Si el navegador lo bloquea (pestaña normal),
        // se muestra un aviso para cerrarla manualmente.
        const closeWindow = () => {
            setTimeout(() => {
                window.close();
                setTimeout(() => {
                    if (statusText) statusText.innerText = 'Apagado \u2014 ya puedes cerrar la pestaña';
                }, 400);
            }, 350);
        };

        fetch('/shutdown', { method: 'POST' })
            .then(() => { markOffline(); closeWindow(); })
            .catch(() => { markOffline(); closeWindow(); });
    });
}

// ==========================================================================
//  RACK DJ (efectos centrales)
// ==========================================================================

/** Ajusta el tempo (playbackRate) de un deck y actualiza su lectura. */
function applyTempo(side, speed) {
    speed = Math.max(0.5, Math.min(1.5, speed));
    state.tempo[side] = speed;
    sendToFrame(side, { action: 'SET_SPEED', value: speed });

    const lcd = document.getElementById(`val-tempo-${side}`);
    if (lcd) lcd.textContent = speed.toFixed(2) + 'x';

    const slider = document.getElementById(`tempo-${side}`);
    if (slider && parseInt(slider.value) !== Math.round(speed * 100)) {
        slider.value = Math.round(speed * 100);
    }
}

/** Frenado de plato: baja el pitch hasta casi cero, pausa y restaura el tempo. */
function brakeDeck(side) {
    const restore = state.tempo[side];
    let s = restore;
    const step = () => {
        s -= 0.12;
        if (s <= 0.25) {
            sendToFrame(side, { action: 'SET_SPEED', value: 0.25 });
            sendToFrame(side, { action: 'PAUSE' });
            state.playback[side] = 'paused';
            updatePlayPauseButton(side, 'paused');
            // Restaura el tempo para la próxima reproducción
            setTimeout(() => sendToFrame(side, { action: 'SET_SPEED', value: restore }), 220);
            return;
        }
        sendToFrame(side, { action: 'SET_SPEED', value: s });
        setTimeout(step, 60);
    };
    step();
}

/** Cue: vuelve al inicio y reproduce. */
function cueDeck(side) {
    sendToFrame(side, { action: 'SEEK', value: 0 });
    sendToFrame(side, { action: 'PLAY' });
}

/** Activa/desactiva un loop de state.loopLen segundos desde la posición actual. */
function toggleLoop(side, btn) {
    const lp = state.loop[side];
    if (lp.active) {
        lp.active = false;
        btn.classList.remove('active');
    } else {
        lp.start = state.time[side] || 0;
        lp.active = true;
        btn.classList.add('active');
    }
}

/** Cicla la longitud del loop entre 2, 4 y 8 segundos. */
function cycleLoopLen(btn) {
    const opts = [2, 4, 8];
    const i = opts.indexOf(state.loopLen);
    state.loopLen = opts[(i + 1) % opts.length];
    btn.textContent = state.loopLen + 's';
}

/** DROP: reproduce ambos canales a la vez (activa la sincronización). */
function dropBoth() {
    if (!syncActive) {
        syncActive = true;
        const sb = document.querySelector('.btn-sync');
        if (sb) sb.classList.add('active');
    }
    sendToFrame('left', { action: 'PLAY' });
    sendToFrame('right', { action: 'PLAY' });
    state.playback.left = 'playing';
    state.playback.right = 'playing';
    updatePlayPauseButton('left', 'playing');
    updatePlayPauseButton('right', 'playing');
    showSyncToast('DROP \u2014 ambos canales');
}

/** Corte del crossfader a un valor fijo (-100 = A, 0 = centro, 100 = B). */
function setCrossfader(value) {
    const cf = document.getElementById('crossfader');
    if (!cf) return;
    cf.value = value;
    updateActualVolumes();
    saveToStorage();
}

function setupDjRack() {
    const ta = document.getElementById('tempo-a');
    const tb = document.getElementById('tempo-b');
    if (ta) ta.addEventListener('input', () => applyTempo('left', ta.value / 100));
    if (tb) tb.addEventListener('input', () => applyTempo('right', tb.value / 100));

    const match = document.getElementById('btn-tempo-match');
    if (match) match.addEventListener('click', () => applyTempo('right', state.tempo.left));

    const reset = document.getElementById('btn-tempo-reset');
    if (reset) reset.addEventListener('click', () => { applyTempo('left', 1); applyTempo('right', 1); });

    document.querySelectorAll('.dj-loop').forEach(b => {
        b.addEventListener('click', () => toggleLoop(b.dataset.side, b));
    });

    const len = document.getElementById('btn-loop-len');
    if (len) len.addEventListener('click', (e) => { e.stopPropagation(); cycleLoopLen(len); });

    document.querySelectorAll('.dj-brake').forEach(b => {
        b.addEventListener('click', () => brakeDeck(b.dataset.side));
    });
    document.querySelectorAll('.dj-cue').forEach(b => {
        b.addEventListener('click', () => cueDeck(b.dataset.side));
    });

    const drop = document.getElementById('btn-drop');
    if (drop) drop.addEventListener('click', dropBoth);

    document.querySelectorAll('.dj-xf').forEach(b => {
        b.addEventListener('click', () => setCrossfader(parseInt(b.dataset.xf, 10)));
    });
}

// ==========================================================================
//  ECUALIZADOR (rack central)
// ==========================================================================

const EQ_LABELS = ['60', '250', '600', '1.5k', '4k', '12k'];

/** Envía las ganancias del EQ de un deck a su frame. */
function sendEq(side) {
    sendToFrame(side, { action: 'SET_EQ', value: state.eq[side] });
}

/** Decks afectados según el objetivo seleccionado. */
function eqDecks() {
    return state.eqTarget === 'both' ? ['left', 'right'] : [state.eqTarget];
}

/** Aplica el valor de una banda al/los deck(s) objetivo. */
function applyEqBand(index, gain) {
    eqDecks().forEach((side) => {
        state.eq[side][index] = gain;
        if (state.eqEnabled) sendEq(side);
    });
}

/** Carga en los sliders los valores del deck de referencia del objetivo. */
function loadEqIntoSliders() {
    const ref = state.eqTarget === 'right' ? 'right' : 'left';
    state.eq[ref].forEach((g, i) => {
        const s = document.getElementById('eq-' + i);
        if (s) s.value = g;
    });
}

/** Aplana el EQ (0 dB) en el/los deck(s) objetivo. */
function resetEq() {
    eqDecks().forEach((side) => {
        state.eq[side] = state.eq[side].map(() => 0);
        if (state.eqEnabled) sendToFrame(side, { action: 'EQ_RESET' });
    });
    loadEqIntoSliders();
}

/** Enciende/apaga el ecualizador en ambos canales (bypass). */
function setEqEnabled(on) {
    state.eqEnabled = on;

    const btn = document.getElementById('btn-eq-power');
    if (btn) {
        btn.classList.toggle('active', on);
        btn.textContent = on ? 'ON' : 'OFF';
    }
    const sec = document.querySelector('.dj-eq');
    if (sec) sec.classList.toggle('eq-off', !on);

    ['left', 'right'].forEach((side) => {
        if (on) {
            sendEq(side);                 // re-aplica la curva guardada
        } else {
            sendToFrame(side, { action: 'EQ_RESET' }); // plano
            updateEqLed(side, false);
        }
    });
}

function setEqTarget(target) {
    state.eqTarget = target;
    document.querySelectorAll('.eq-tgt').forEach((b) => {
        b.classList.toggle('active', b.dataset.target === target);
    });
    loadEqIntoSliders();
}

/** Enciende/apaga el LED que indica EQ activo en un canal. */
function updateEqLed(side, active) {
    state.eqActive[side] = active;
    const led = document.querySelector(`.eq-led[data-side="${side}"]`);
    if (led) led.classList.toggle('on', active);
}

function setupEqualizer() {
    for (let i = 0; i < EQ_LABELS.length; i++) {
        const s = document.getElementById('eq-' + i);
        if (s) s.addEventListener('input', () => applyEqBand(i, parseInt(s.value, 10)));
    }
    document.querySelectorAll('.eq-tgt').forEach((b) => {
        b.addEventListener('click', () => setEqTarget(b.dataset.target));
    });
    const reset = document.getElementById('btn-eq-reset');
    if (reset) reset.addEventListener('click', resetEq);

    const power = document.getElementById('btn-eq-power');
    if (power) power.addEventListener('click', () => setEqEnabled(!state.eqEnabled));
}

// ==========================================================================
//  INICIALIZACIÓN
// ==========================================================================

document.addEventListener('DOMContentLoaded', () => {
    loadFromStorage();
    applyFadersToSliders();

    setupGuideBanner();
    setupBrowserInterface();
    setupPlaybackControls();
    setupMobilePanelToggle();
    setupKeyboardShortcuts();
    setupShutdownButton();
    setupDjRack();
    setupEqualizer();

    updateHistoryDatalist('left');
    updateHistoryDatalist('right');
    updatePlatformIndicator('left', DEFAULT_URL);
    updatePlatformIndicator('right', DEFAULT_URL);
    updateFavoriteButton('left');
    updateFavoriteButton('right');

    // Sliders: en vivo con 'input', persistir al soltar con 'change'
    ['volume-a', 'volume-b', 'crossfader'].forEach(id => {
        const el = document.getElementById(id);
        el.addEventListener('input', updateActualVolumes);
        el.addEventListener('change', saveToStorage);
    });

    // Carga inicial: home de YouTube en ambos paneles
    loadUrlInPanel('left', DEFAULT_URL);
    loadUrlInPanel('right', DEFAULT_URL);

    // Estado de volumen inicial
    updateActualVolumes();

    // Animación de VU mientras algo reproduce
    setInterval(() => {
        if (state.playback.left === 'playing') animateVuMeter('left', state.volumes.left);
        if (state.playback.right === 'playing') animateVuMeter('right', state.volumes.right);
    }, 100);
});

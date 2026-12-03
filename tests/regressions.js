// Executed in a disposable browser profile by browser.cjs using real DOM, media and IndexedDB APIs.
(async () => {
    const results = [];
    function check(condition, message) { if (!condition) throw new Error(message); }
    async function test(name, fn) {
        try { await fn(); results.push({ name }); }
        catch (error) { results.push({ name, error: error.message || String(error) }); }
    }
    function useAlarm(alarm) {
        for (const id of Object.keys(armed)) delete armed[id];
        state.alarms = [alarm];
        state.selectedAlarmId = alarm.id;
        alarm.station = 'classic';
        state.volume = 0;
        armAll();
    }
    try {
        const startup = await window.startupReport;
        await test('The initial HTML hides uninitialised controls and the first landscape uses local time', () => {
            check(startup.beforeScripts && startup.correctScene, 'incorrect first frame');
        });
        await test('The landscape already has painted pixels when the app becomes visible', () => {
            check(startup.paintedAtReveal, 'controls appeared over an empty canvas');
        });
        await test('Resizing the landscape leaves a painted bitmap in the same rendering cycle', () => {
            const previousStyle = sky.style.cssText;
            const previousWidth = sky.cv.width;
            try {
                sky.style.setProperty('width', '271px', 'important');
                sky.style.setProperty('height', '173px', 'important');
                sky._resize();
                check(sky.cv.width !== previousWidth && hasLandscapePixels(sky.cv), 'resize exposed an empty canvas');
            } finally {
                sky.style.cssText = previousStyle;
                sky._resize();
            }
        });
        await test('Saved alarm, language and deep link appear while IndexedDB is still pending', () => {
            check(startup.restored, 'interface waited for local audio');
        });
        while (!state.alarms.length) await new Promise(resolve => setTimeout(resolve, 20));
        await test('All five tabs render and the stopwatch records a lap', () => {
            for (const tab of TABS) {
                setTab(tab);
                check(document.querySelector('.sec:not([hidden])').dataset.sec === tab, tab);
            }
            setTab('stopwatch');
            $('swMainBtn').click();
            $('swLap').click();
            check(state.sw.laps.length === 1 && $('swLaps').children.length === 1, 'lap');
            $('swReset').click();
        });
        await test('A missed one-shot expires instead of ringing tomorrow', () => {
            const alarm = newAlarm(7, 0);
            useAlarm(alarm);
            armed[alarm.id] = Date.now() - MAX_LATE_MS - 1000;
            checkAlarms();
            check(!alarm.on && !state.ringing, 'missed alarm still enabled');
        });
        await test('A missed weekly alarm still rings for today after a long sleep', () => {
            const now = new Date();
            const alarm = newAlarm(now.getHours(), now.getMinutes());
            alarm.days.fill(true);
            useAlarm(alarm);
            armed[alarm.id] = Date.now() - 7 * 86400000;
            checkAlarms();
            try { check(state.ringing === alarm.id, 'today was skipped'); }
            finally { if (state.ringing) finishRing(false); }
        });
        await test('Reload preserves the one-shot deadline and snooze survives dismissal of the dialog', () => {
            const alarm = newAlarm(7, 0);
            useAlarm(alarm);
            const saved = readJSON('alarmSettings', {});
            check(saved.alarms[0].onceAt === armed[alarm.id], 'deadline not persisted');
            alarm.onceAt = Date.now() - 1000;
            saveAlarms();
            loadAlarms({});
            armAll();
            setTab('timer');
            checkAlarms();
            try {
                check(state.ringing === alarm.id && app.inert && document.activeElement === $('ringStop'), 'ring focus');
                renderTimer();
                check(document.title.startsWith('⏰'), 'timer overwrote alarm title');
                check(!readJSON('alarmSettings', {}).alarms[0].on, 'reload would ring twice');
                $('ringSnooze').click();
                const current = selectedAlarm();
                check(current.on && current.snoozeUntil > Date.now() && armed[current.id] === current.snoozeUntil && !app.inert, 'snooze');
            } finally { if (state.ringing) finishRing(false); }
        });
        await test('Pausing at the timer deadline delivers exactly one completion', () => {
            setTab('timer');
            Object.assign(state.timer, { total: 1000, remain: 1000, end: Date.now() - 1, running: true, done: false, station: 'classic' });
            $('tmMain').click();
            check(state.timer.done && !state.timer.running && engine.getState().purpose === 'timer', 'lost timer signal');
            timerTick();
            $('tmReset').click();
            check(!engine.getState().playing && !state.timer.done, 'reset');
        });
        await test('Alarms due in one minute ring once and take priority over a timer', () => {
            const first = newAlarm(7, 0), second = newAlarm(7, 0);
            useAlarm(first);
            state.alarms.push(second);
            armed[first.id] = armed[second.id] = Date.now() - 10;
            checkAlarms();
            try {
                check(state.ringing === first.id, 'first alarm');
                finishTimer();
                check(engine.getState().purpose === 'alarm' && state.timer.done, 'timer interrupted alarm');
            } finally { if (state.ringing) finishRing(false); }
            check(!state.ringing && !first.on && !second.on, 'duplicate alarm');
        });
        await test('A suspended classic alarm uses one loop and releases it on stop or snooze', async () => {
            const ctx = engine.unlock();
            await ctx.suspend();
            const oscillate = ctx.createOscillator;
            const source = ctx.createBufferSource;
            const interval = window.setInterval;
            const sources = [];
            const repeats = [];
            let oscillators = 0;
            try {
                ctx.createOscillator = function () { oscillators++; return oscillate.call(this); };
                ctx.createBufferSource = function () {
                    const node = source.call(this);
                    const record = { node, stopped: 0, disconnected: 0 };
                    sources.push(record);
                    for (const [method, key] of [['stop', 'stopped'], ['disconnect', 'disconnected']]) {
                        const original = node[method];
                        node[method] = function (...args) { record[key]++; return original.apply(this, args); };
                    }
                    return node;
                };
                window.setInterval = (fn, delay, ...args) => {
                    if (delay === 3000) repeats.push(fn);
                    return interval(fn, delay, ...args);
                };
                const alarm = newAlarm(7, 0);
                useAlarm(alarm);
                armed[alarm.id] = Date.now() - 10;
                checkAlarms();
                await ctx.suspend();
                for (let i = 0; i < 600; i++) repeats.forEach(tick => tick());
                check(oscillators === 0 && sources.length === 1 && sources[0].node.loop, 'queued extra notes');
                const buffer = sources[0].node.buffer;
                check(buffer.duration === 3 && buffer.getChannelData(0).some(sample => Math.abs(sample) > 0.05), 'empty chord');
                $('ringSnooze').click();
                armed[alarm.id] = Date.now() - 10;
                checkAlarms();
                check(sources.length === 2 && sources[1].node.buffer === buffer, 'chord buffer reallocated');
                $('ringStop').click();
                check(sources.every(r => r.stopped === 1 && r.disconnected === 1), 'source left connected');
            } finally {
                if (state.ringing) finishRing(false);
                window.setInterval = interval;
                ctx.createBufferSource = source;
                ctx.createOscillator = oscillate;
            }
        });
        await test('A missing local track activates the backup signal for an alarm', async () => {
            saveCustomStations([{ id: 'missing', name: 'Missing', items: [{ k: 'file', fileId: 987654 }] }]);
            try {
                engine.play('custom-missing', { purpose: 'alarm' });
                for (let i = 0; i < 100 && !engine.getState().fallback; i++) {
                    await new Promise(resolve => setTimeout(resolve, 10));
                }
                check(engine.getState().fallback, 'no backup signal');
            } finally { engine.stop(); }
        });
        await test('Radio recovery releases the backup loop while the alarm stays on', async () => {
            const ctx = engine.unlock();
            const makeSource = ctx.createBufferSource;
            const makeItem = createItemAdapter;
            const later = window.setTimeout;
            let reconnect, attempts = 0, stops = 0, disconnects = 0;
            try {
                ctx.createBufferSource = function () {
                    const node = makeSource.call(this);
                    const stop = node.stop, disconnect = node.disconnect;
                    node.stop = function () { stops++; return stop.call(this); };
                    node.disconnect = function () { disconnects++; return disconnect.call(this); };
                    return node;
                };
                window.setTimeout = (fn, delay, ...args) => {
                    if (delay === PLAYBACK.BACKGROUND_RETRY_MS * 3) reconnect = fn;
                    return later(fn, delay, ...args);
                };
                createItemAdapter = async (item, playback) => {
                    if (++attempts === 1) throw Object.assign(new Error('offline'), { permanent: true });
                    playback.playing();
                    return { destroy() {}, getTime: () => 1, setVolume() {} };
                };
                saveCustomStations([{ id: 'recovery', name: 'Radio', items: [{ k: 'stream', url: 'https://radio.example/live' }] }]);
                engine.play('custom-recovery', { purpose: 'alarm' });
                await new Promise(resolve => later(resolve, 0));
                check(engine.getState().fallback && reconnect, 'backup did not start');
                reconnect();
                await new Promise(resolve => later(resolve, 0));
                check(engine.getState().playing && !engine.getState().fallback, 'radio did not resume');
                check(stops === 1 && disconnects === 1, 'backup loop still active');
            } finally {
                engine.stop();
                window.setTimeout = later;
                createItemAdapter = makeItem;
                ctx.createBufferSource = makeSource;
            }
        });
        await test('An hour of failed radio retries keeps one backup loop and snooze cancels retries', async () => {
            const ctx = engine.unlock();
            const makeSource = ctx.createBufferSource, makeBuffer = ctx.createBuffer;
            const originalAudio = window.Audio;
            const now = Date.now;
            const later = window.setTimeout, cancel = window.clearTimeout;
            const every = window.setInterval, cancelEvery = window.clearInterval;
            const retries = new Map(), supervisors = new Map(), buffers = [];
            const retryDelays = [...PLAYBACK.RETRY_DELAYS_MS, PLAYBACK.BACKGROUND_RETRY_MS];
            let nextId = -1, time = now(), activeMedia = 0, peakMedia = 0, allocations = 0;
            let source, lastConnection, connectionCount = 0, stops = 0, disconnects = 0;
            let peakSources = 0;
            const release = () => Promise.resolve().then(() => Promise.resolve());
            const retry = async () => {
                check(retries.size === 1, 'expected exactly one scheduled retry');
                const [id, { fn, delay }] = retries.entries().next().value;
                retries.delete(id);
                time += delay;
                fn();
                await release();
                return lastConnection;
            };
            const waitForBackup = async () => {
                for (let i = 0; i < 10 && !engine.getState().fallback && retries.size; i++) {
                    const radio = await retry();
                    radio.dispatchEvent(new Event('error'));
                    for (const tick of supervisors.values()) tick();
                }
                check(engine.getState().fallback, 'transient radio outage did not start backup');
            };
            try {
                Date.now = () => time;
                window.setTimeout = (fn, delay, ...args) => {
                    if (!retryDelays.includes(delay)) return later(fn, delay, ...args);
                    const id = nextId--;
                    retries.set(id, { fn: () => fn(...args), delay });
                    return id;
                };
                window.clearTimeout = id => { if (id < 0) retries.delete(id); else cancel(id); };
                window.setInterval = (fn, delay, ...args) => {
                    if (delay !== 1000) return every(fn, delay, ...args);
                    const id = nextId--;
                    supervisors.set(id, () => fn(...args));
                    return id;
                };
                window.clearInterval = id => { if (id < 0) supervisors.delete(id); else cancelEvery(id); };
                window.Audio = class extends EventTarget {
                    constructor() {
                        super();
                        lastConnection = this;
                        connectionCount++;
                        peakMedia = Math.max(peakMedia, ++activeMedia);
                    }
                    play() { return Promise.resolve(); }
                    pause() {}
                    load() {}
                    removeAttribute(name) {
                        if (name === 'src') {
                            check(!this.released, 'radio adapter released twice');
                            this.released = true;
                            activeMedia--;
                        }
                    }
                };
                ctx.createBuffer = function (...args) { allocations++; return makeBuffer.apply(this, args); };
                try {
                    ctx.createBufferSource = function () {
                        const node = makeSource.call(this);
                        const stop = node.stop, disconnect = node.disconnect;
                        node.stop = function () { stops++; return stop.call(this); };
                        node.disconnect = function () { disconnects++; return disconnect.call(this); };
                        const start = node.start;
                        node.start = function (...args) {
                            buffers.push(this.buffer);
                            peakSources = Math.max(peakSources, buffers.length - stops);
                            return start.apply(this, args);
                        };
                        source = node;
                        return node;
                    };
                    const alarm = newAlarm(7, 0);
                    useAlarm(alarm);
                    saveCustomStations([{ id: 'flaky', name: 'Flaky radio', items: [{ k: 'stream', url: 'https://radio.example/live' }] }]);
                    alarm.station = 'custom-flaky';
                    armed[alarm.id] = time - 10;
                    checkAlarms();
                    await release();
                    const initial = lastConnection;
                    initial.dispatchEvent(new Event('playing'));
                    check(state.ringing === alarm.id && !engine.getState().fallback, 'radio did not start');
                    initial.dispatchEvent(new Event('error'));
                    await waitForBackup();
                    const beginning = time;
                    for (let i = 0; i < 180; i++) {
                        const radio = await retry();
                        radio.dispatchEvent(new Event('error'));
                        for (const tick of supervisors.values()) tick();
                        check(engine.getState().fallback && activeMedia === 0, 'backup lost or radio not released');
                    }
                    check(time - beginning >= 60 * 60000 && buffers.length === 1 && stops === 0 &&
                        source.loop && source.buffer.duration === 3 && peakMedia === 1 && peakSources === 1,
                        'hour of retries allocated extra audio or interrupted backup');
                    const radio = await retry();
                    radio.dispatchEvent(new Event('playing'));
                    check(!engine.getState().fallback && stops === 1 && disconnects === 1, 'recovery left backup connected');
                    radio.dispatchEvent(new Event('error'));
                    await waitForBackup();
                    check(buffers.length === 2 && buffers[0] === buffers[1] && allocations === 0,
                        'second outage did not reuse the existing sample buffer');
                    const staleRetry = retries.values().next().value.fn;
                    const count = connectionCount;
                    $('ringSnooze').click();
                    staleRetry();
                    await release();
                    check(!state.ringing && alarm.snoozeUntil > time && !engine.getState().playing &&
                        connectionCount === count && !retries.size && !supervisors.size &&
                        stops === 2 && disconnects === 2 && activeMedia === 0,
                        'snooze left a pending retry or live audio');
                } finally {
                    if (state.ringing) finishRing(false); else engine.stop();
                    ctx.createBuffer = makeBuffer;
                }
            } finally {
                Date.now = now;
                window.Audio = originalAudio;
                window.setTimeout = later;
                window.clearTimeout = cancel;
                window.setInterval = every;
                window.clearInterval = cancelEvery;
                ctx.createBufferSource = makeSource;
            }
        });
        await test('Disabling an alarm while a wake lock request is pending releases the lock', async () => {
            const alarm = newAlarm(8, 0);
            alarm.on = false;
            useAlarm(alarm);
            await new Promise(resolve => setTimeout(resolve, 30));
            const descriptor = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
            const waiters = [];
            let releases = 0;
            const lock = new EventTarget();
            lock.release = async () => { releases++; };
            Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
                request: () => new Promise(resolve => waiters.push(resolve))
            } });
            try {
                alarm.on = true;
                const pending = requestWakeLock();
                updateWakeLock();
                alarm.on = false;
                updateWakeLock();
                waiters.forEach(resolve => resolve(lock));
                await pending;
                check(waiters.length === 1 && releases === 1 && !wakeLock, 'late lock leaked');
            } finally {
                if (descriptor) Object.defineProperty(navigator, 'wakeLock', descriptor);
                else delete navigator.wakeLock;
            }
        });
        await test('Relative M3U and PLS paths resolve against the playlist', async () => {
            const original = window.fetch;
            try {
                for (const body of ['#EXTM3U\n../radio/live', '[playlist]\nTitle1=Radio\nFile1=../radio/live']) {
                    window.fetch = async () => new Response(body);
                    const stream = await parsePlaylistFile('https://example.test/lists/top.m3u');
                    check(stream === 'https://example.test/radio/live', stream);
                }
            } finally { window.fetch = original; }
        });
        await test('Imported HLS manifests keep their segments and legacy uploads remain playable', async () => {
            const manifest = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttps://example.test/one.ts\n';
            const input = { files: [new File([manifest], 'radio.m3u8')], value: 'radio.m3u8' };
            const [item] = await readPickedFiles(input);
            check(item.k === 'hls' && streamKind(item.url) === 'hls', 'treated as a single stream segment');
            const old = 'data:audio/x-mpegurl;base64,' + btoa(manifest);
            check(await parsePlaylistFile(old) === item.url, 'legacy manifest lost');
        });
        await test('Aborted IndexedDB transaction never reports a saved audio file', async () => {
            let rejected = false;
            try {
                await dbRequest(() => {
                    const store = dbStore('readwrite');
                    const request = store.add({ stationId: 'abort', data: new Blob(['x']) });
                    request.addEventListener('success', () => store.transaction.abort());
                    return request;
                });
            } catch (e) { rejected = true; }
            check(rejected, 'write resolved before transaction completed');
        });
        await test('Legacy audio migration waits for storage and preserves the original track', async () => {
            const previous = localStorage.getItem(STATIONS_KEY);
            const audio = 'data:audio/wav;base64,AQID';
            const old = [{ id: 'boot-legacy', type: 'local', name: 'Old station', files: [{ name: 'old.wav', data: audio }] }];
            let fileId;
            try {
                writeJSON(STATIONS_KEY, old);
                let ready;
                const migration = migrateCustomStations(new Promise(resolve => { ready = resolve; }));
                await Promise.resolve();
                check(readJSON(STATIONS_KEY, [])[0].type === 'local', 'premature migration');
                ready(true);
                await migration;
                fileId = findCustomStation('custom-boot-legacy').items[0].fileId;
                check((await getFileFromDB(fileId)).data === audio, 'audio lost');
            } finally {
                if (fileId != null) await deleteFileFromDB(fileId);
                if (previous == null) localStorage.removeItem(STATIONS_KEY);
                else localStorage.setItem(STATIONS_KEY, previous);
            }
        });
        const file = new File(['test audio'], 'test.mp3');
        const item = { k: 'file', file };
        const station = id => ({ id, name: id, items: [{ k: 'stream', url: 'https://example.test/' }], loop: true });
        await test('Switching playlists during an import keeps the file with its original station', async () => {
            saveCustomStations([station('a'), station('b')]);
            state.editId = 'a';
            const pending = addItemsToEdited([item]);
            state.editId = 'b';
            await pending;
            check(findCustomStation('custom-a').items.length === 2 && findCustomStation('custom-b').items.length === 1, 'wrong station');
        });
        await test('Failed metadata save rolls back newly stored audio', async () => {
            saveCustomStations([station('quota')]);
            state.editId = 'quota';
            const original = Storage.prototype.setItem;
            const originalAlert = window.alert;
            try {
                window.alert = () => {};
                Storage.prototype.setItem = function(key, value) {
                    if (key === STATIONS_KEY) throw new Error('test quota');
                    return original.call(this, key, value);
                };
                await addItemsToEdited([item]);
            } finally { Storage.prototype.setItem = original; window.alert = originalAlert; }
            check(!(await loadFilesFromDB('quota')).length && findCustomStation('custom-quota').items.length === 1, 'orphaned file');
        });
        await test('Deleted station cannot keep a pending import or reopen its editor', async () => {
            saveCustomStations([station('gone'), station('keep')]);
            state.editId = 'gone';
            const pending = addItemsToEdited([item]);
            saveCustomStations([station('keep')]);
            renderStations();
            await pending;
            check(!state.editId && !$('stListMode').hidden && $('stEditor').hidden, 'empty editor');
            check(!(await loadFilesFromDB('gone')).length, 'orphaned file');
        });
        await test('Removing the current track starts its replacement', async () => {
            const original = window.Audio;
            const played = [];
            try {
                window.Audio = class extends EventTarget {
                    set src(value) { this.url = value; }
                    play() { played.push(this.url); return Promise.resolve(); }
                    pause() {}
                    load() {}
                    removeAttribute() {}
                };
                const playlist = station('tracks');
                playlist.items = ['first', 'second'].map(name => ({ k: 'stream', url: location.origin + '/' + name }));
                saveCustomStations([playlist]);
                state.editId = 'tracks';
                engine.play('custom-tracks');
                await new Promise(resolve => setTimeout(resolve, 0));
                removeItem(0);
                check(played.length === 2 && played[1].endsWith('/second'), 'old track kept playing');
            } finally { engine.stop(); window.Audio = original; }
        });
        await test('A weekly deadline survives reload and is consumed just once', () => {
            const now = new Date();
            const alarm = newAlarm(now.getHours(), now.getMinutes());
            alarm.days.fill(true);
            useAlarm(alarm);
            alarm.weeklyAt = new Date(now).setSeconds(0, 0);
            saveAlarms();
            loadAlarms({});
            armAll();
            checkAlarms();
            try { check(state.ringing === alarm.id, 'reload skipped this occurrence'); }
            finally { if (state.ringing) finishRing(false); }
            loadAlarms({});
            armAll();
            checkAlarms();
            check(!state.ringing && armed[alarm.id] > Date.now(), 'same occurrence rang twice');
        });
        await test('Held keys do not add stopwatch laps or restart the timer', () => {
            const repeat = code => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, repeat: true, code }));
            setTab('stopwatch');
            resetStopwatch();
            toggleStopwatch();
            repeat('KeyL');
            check(!state.sw.laps.length, 'repeated lap');
            resetStopwatch();
            setTab('timer');
            resetTimer();
            repeat('Space');
            check(!state.timer.running, 'repeated timer toggle');
        });
        await test('Stopwatch tolerates old laps, clock rollback and a large history', () => {
            try {
                writeJSON('stopwatchState', { elapsedTime: 50, startTime: Date.now() + 60000,
                    isRunning: true, laps: [40, 100, 30, null] });
                loadOtherState();
                check(swElapsed() >= 100 && state.sw.laps.length === 2, 'negative time or lap');
                toggleStopwatch();
                check(swElapsed() >= 100, 'pause lost recorded lap');
                state.sw.laps = Array.from({ length: 180000 }, (_, i) => i);
                renderStopwatch();
                check($('swLaps').children.length === 5, 'large lap history');
            } finally { resetStopwatch(); }
        });
        await test('Unavailable notification permission does not prevent starting a timer', () => {
            const descriptor = Object.getOwnPropertyDescriptor(window, 'Notification');
            try {
                Object.defineProperty(window, 'Notification', { configurable: true, value: {
                    permission: 'default', requestPermission() { throw new Error('restricted'); }
                } });
                toggleTimer();
                check(state.timer.running, 'timer did not start');
            } finally {
                resetTimer();
                if (descriptor) Object.defineProperty(window, 'Notification', descriptor);
                else delete window.Notification;
            }
        });
        await test('Numeric legacy station IDs remain selectable after migration', async () => {
            writeJSON(STATIONS_KEY, [{ id: 17, type: 'radio', name: 'Radio', url: 'https://radio.example/live' }]);
            const keys = await migrateCustomStations(true);
            check(findCustomStation(keys['custom-0'])?.name === 'Radio', 'station lost');
            openEditor('17');
            check(editedStation()?.name === 'Radio', 'editor cannot open migrated station');
        });
        await test('Link classification respects the hostname, path and URL fragment', () => {
            const [video, legacy, playlist, radio, hls, pls] = parseLinks([
                'https://youtu.be/123456789ab', 'youtube.com/watch?v=123456789ab',
                'https://music.youtube.com/playlist?list=PL42', 'https://radio.example/youtube?list=live',
                'https://radio.example/live.m3u8#main', 'https://radio.example/live.pls#main'
            ].join('\n'));
            check(video.vid === '123456789ab' && legacy.vid === video.vid && playlist.list === 'PL42', 'YouTube link');
            check(radio.k === 'stream' && hls.k === 'hls' && pls.k === 'm3u', 'radio link');
            check(streamKind('https://radio.example/live?file=a.m3u8') === 'stream', 'misread query as path');
        });
        await test('A redirected remote playlist uses its final directory', async () => {
            const original = window.fetch;
            try {
                window.fetch = async () => ({ ok: true, url: 'https://cdn.example/dir/list.m3u', text: async () => 'live' });
                const stream = await parsePlaylistFile('https://radio.example/start.m3u');
                check(stream === 'https://cdn.example/dir/live', stream);
            } finally { window.fetch = original; }
        });
        await test('Native HLS starts without waiting for a script download', async () => {
            const original = HTMLMediaElement.prototype.canPlayType, ensure = ensureHls, create = createAudioAdapter;
            try {
                HTMLMediaElement.prototype.canPlayType = () => 'probably';
                let loads = 0;
                ensureHls = async () => { loads++; throw new Error('offline'); };
                createAudioAdapter = url => ({ url });
                const media = await createHlsAdapter('https://radio.example/live.m3u8', { isCurrent: () => true });
                check(!loads && media.url.endsWith('live.m3u8'), 'waited for the CDN');
            } finally { HTMLMediaElement.prototype.canPlayType = original; ensureHls = ensure; createAudioAdapter = create; }
        });
        await test('Landscape reconnects with one canvas', () => {
            const canvas = sky.querySelector('canvas'), parent = sky.parentNode, sibling = sky.nextSibling;
            sky.remove();
            parent.insertBefore(sky, sibling);
            check(sky.querySelectorAll('canvas').length === 1 && sky.cv === canvas, 'canvas duplicated');
        });
        await test('Both languages cover all labelled controls and sleep alarms cross midnight', () => {
            const original = lang;
            try {
                for (lang of ['en', 'ru']) {
                    applyLanguage();
                    for (const attr of ['data-i18n', 'data-i18n-aria', 'data-i18n-placeholder']) {
                        for (const node of document.querySelectorAll('[' + attr + ']')) {
                            check(typeof t(node.getAttribute(attr)) === 'string', lang + ' ' + node.getAttribute(attr));
                        }
                    }
                }
                setTab('sleep');
                Object.assign(state.sleep, { mode: 'bed', h: 23, m: 45 });
                renderSleep();
                $('slCards').querySelector('.sl-add').click();
                check(selectedAlarm().h === 4 && selectedAlarm().m === 30, 'wrong alarm after midnight');
            } finally { lang = original; applyLanguage(); }
        });
        await test('Leap-year December 31 has its own landscape day', () => {
            check(dayOfYear(new Date(2028, 11, 31)) === 366, 'wrong day');
        });
    } catch (error) { results.push({ name: 'browser setup', error: String(error) }); }
    console.log('ISKR_TEST_RESULT ' + encodeURIComponent(JSON.stringify(results)));
})();

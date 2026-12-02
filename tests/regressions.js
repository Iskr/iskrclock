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
        await test('Leap-year December 31 has its own landscape day', () => {
            check(dayOfYear(new Date(2028, 11, 31)) === 366, 'wrong day');
        });
    } catch (error) { results.push({ name: 'browser setup', error: String(error) }); }
    console.log('ISKR_TEST_RESULT ' + encodeURIComponent(JSON.stringify(results)));
})();

// Runs after the HTML is parsed, before the deferred application scripts.
window.startupReport = new Promise(resolve => {
    const app = document.getElementById('app');
    const beforeScripts = getComputedStyle(app).display === 'none';
    const alarm = { id: 'saved', h: 9, m: 45, on: false, label: 'Saved alarm', station: 'classic' };
    localStorage.setItem('alarmSettings', JSON.stringify({ v: 2, alarms: [alarm], selectedAlarmId: alarm.id }));
    localStorage.setItem('language', 'en');
    history.replaceState(null, '', '#timer');

    let correctScene = false;
    document.querySelector('script[src^="iskr-sky.js"]').addEventListener('load', () => {
        const now = new Date();
        const day = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(now.getFullYear(), 0, 0)) / 864e5;
        const sky = document.getElementById('sky');
        correctScene = sky.year === now.getFullYear() && sky.doy === day
            && Math.abs(sky.hour - now.getHours() - now.getMinutes() / 60) < 0.02;
    });

    // Hold the real database's success notification until the initial UI has been inspected.
    const open = IDBFactory.prototype.open;
    let holding = true, deliver;
    IDBFactory.prototype.open = function (...args) {
        const request = open.apply(this, args);
        request.addEventListener('success', event => {
            if (!holding) return;
            event.stopImmediatePropagation();
            deliver = () => request.onsuccess?.call(request, event);
        }, { once: true });
        return request;
    };

    document.addEventListener('DOMContentLoaded', () => setTimeout(() => {
        const restored = !app.hidden && document.documentElement.lang === 'en'
            && document.querySelector('[aria-current="page"]')?.dataset.tab === 'timer'
            && document.getElementById('alH').textContent === '09' && document.getElementById('alM').textContent === '45'
            && document.getElementById('alLabel').value === alarm.label && !!document.getElementById('date').textContent;
        holding = false;
        IDBFactory.prototype.open = open;
        deliver?.();
        resolve({ beforeScripts, correctScene, restored });
    }, 1200), { once: true });
});

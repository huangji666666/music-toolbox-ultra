// One-way state channel for Android audio focus. Observe transport controls,
// not the visualizer, the moving playhead or every scheduled sound.
window.addEventListener('message', function bind(event) {
    if (event.data !== 'ultra:playback' || event.source || event.ports?.length !== 1) return;
    window.removeEventListener('message', bind);
    const port = event.ports[0];
    let active = false;
    function sync() {
        if (!App._readyV34) return;
        const playing = !!(SightMetronome.playing || (!window.UltraBeat?.active &&
            (Metro.playing || Metro.ramp?.running || DrumWorkshop.playing)));
        if (playing === active) return;
        active = playing;
        port.postMessage(active ? 'play' : 'idle');
    }
    window.addEventListener('ultra-beat-state', sync);
    const controls = new MutationObserver(sync);
    function watchButtons() {
        controls.disconnect();
        for (const button of document.querySelectorAll('#play-btn,#sight-metro-toggle,#drum-play')) {
            controls.observe(button, {attributes: true, childList: true});
        }
        sync();
    }
    // The editor is mounted after entry and replaces its transport on re-render.
    const editor = new MutationObserver(bindEditor);
    function bindEditor() {
        const workspace = document.getElementById('drum-workspace');
        if (workspace) {
            editor.disconnect();
            editor.observe(workspace, {childList: true});
        }
        watchButtons();
    }
    editor.observe(document.getElementById('page-metro'), {childList: true});
    bindEditor();
});

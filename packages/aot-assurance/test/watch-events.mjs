// Let Vite/Rolldown discover the change. No synthetic plugin hooks, manual invalidation, or server restarts.
export function nextBuild(watcher, label) {
  return new Promise((resolveBuild, reject) => {
    let result;
    const timer = setTimeout(() => {
      watcher.off('event', listen);
      reject(new Error(`No watch build completed for ${label}`));
    }, 45_000);
    function listen(event) {
      if (event.code === 'BUNDLE_END' || event.code === 'ERROR') result = event;
      if (event.code !== 'END' || result == null) return;
      clearTimeout(timer);
      watcher.off('event', listen);
      resolveBuild(result);
    }
    watcher.on('event', listen);
  });
}

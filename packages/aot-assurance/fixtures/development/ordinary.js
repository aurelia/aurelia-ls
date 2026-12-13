/* global document */
// An independent Vite boundary. The Aurelia entry has no application-written HMR handlers.
document.querySelector('#independent').textContent = 'original';
if (import.meta.hot) import.meta.hot.accept();

// Studio navigation is visible while its modules and recovery draft load.
(() => {
  let pending;
  function remember(event) {
    const button = event.target.closest?.('.header-actions button, #editSource, #tuneButton');
    if (button) pending = button;
  }
  document.addEventListener('click', remember);
  document.addEventListener('typescape-startup-navigation', event => {
    document.removeEventListener('click', remember);
    if (pending) {
      event.preventDefault();
      pending.focus({ preventScroll: true });
      pending.click();
    }
  }, { once: true });
})();

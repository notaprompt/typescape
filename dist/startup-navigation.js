// The toolbar can receive clicks while Studio loads its modules and recovery draft.
(() => {
  let pending;
  function remember(event) {
    const button = event.target.closest?.('.header-actions button');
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

// Keep the app itself (sw.js) in the browser, so an open needs no round trip home before it can show the
// saved list and pages. Not in Firefox, which starts a worker before it shows anything, slowly on a
// phone; there the page's Cache-Control does it (internal/ui/routes.go).
export function registerShell() {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD || /Firefox\//.test(navigator.userAgent)) return;
  window.addEventListener("load", () => setTimeout(() => navigator.serviceWorker.register("/sw.js").catch(() => {}), 1500));
}

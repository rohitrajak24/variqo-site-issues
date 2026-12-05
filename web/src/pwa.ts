// Progressive Web App registration and home-screen install prompt helper.
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let listenersBound = false;

export function registerVariqoPwa(onInstallReady: (triggerInstall: () => Promise<boolean>) => void): void {
  if (typeof window === "undefined") {
    return;
  }
  if (!listenersBound) {
    listenersBound = true;
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      void navigator.serviceWorker.register("./sw.js").catch(() => undefined);
    }
    window.addEventListener("beforeinstallprompt", (ev) => {
      ev.preventDefault();
      deferredPrompt = ev as BeforeInstallPromptEvent;
      onInstallReady(async () => {
        if (deferredPrompt === null) return false;
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        deferredPrompt = null;
        return choice.outcome === "accepted";
      });
    });
  }
  if (deferredPrompt !== null) {
    onInstallReady(async () => {
      if (deferredPrompt === null) return false;
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      deferredPrompt = null;
      return choice.outcome === "accepted";
    });
  }
}

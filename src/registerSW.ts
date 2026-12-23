export interface RegisterSWOptions {
  onNeedRefresh?: (applyUpdate: () => void) => void;
}

export async function registerSW(
  options: RegisterSWOptions = {},
): Promise<void> {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;

  const base = import.meta.env.BASE_URL || "/";
  const swUrl = `${base}sw.js`;

  try {
    const registration = await navigator.serviceWorker.register(swUrl, {
      scope: base,
    });

    let refreshing = false;
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // Ignore the initial claim on a fresh/incognito load (no prior controller).
      if (!hadController) {
        hadController = true;
        return;
      }
      if (refreshing) return;
      refreshing = true;
      location.reload();
    });

    const notifyWaiting = (worker: ServiceWorker) => {
      const applyUpdate = () => worker.postMessage({ type: "SKIP_WAITING" });
      if (options.onNeedRefresh) {
        options.onNeedRefresh(applyUpdate);
      } else {
        setTimeout(applyUpdate, 1500);
      }
    };

    if (registration.waiting && navigator.serviceWorker.controller) {
      notifyWaiting(registration.waiting);
    }

    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      if (!installing) return;

      installing.addEventListener("statechange", () => {
        if (
          installing.state === "installed" &&
          navigator.serviceWorker.controller
        ) {
          notifyWaiting(installing);
        }
      });
    });
  } catch (err) {
    console.error("Service worker registration failed:", err);
  }
}

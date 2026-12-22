import { setConfig } from "@config";
import { store, setStore, t } from "@stores";
import { createSignal, onSettled, Show } from "solid-js";

export default function Login() {
  const [email, setEmail] = createSignal("");
  const [pw, setPw] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  let dialogRef!: HTMLDialogElement;

  onSettled(() => {
    dialogRef.showModal();
  });

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    setLoading(true);

    fetch(`${store.api}/syncHash`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email(), password: pw() }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const errorMessage = await res.text();
          throw new Error(errorMessage);
        }
        return res.text();
      })
      .then((hash) => {
        setStore((s) => {
          s.snackbar = t("login_syncing");
        });

        import("@modules/cloudSync").then(({ runSync }) => {
          runSync(hash)
            .then((result) => {
              setStore((s) => {
                s.snackbar = result.message;
              });
              if (result.success) {
                setConfig("dbsync", hash);
                dialogRef.close();
                dialogRef.remove();
              } else if (
                result.message.toLowerCase().includes("quota") ||
                result.message.includes("429") ||
                result.message.includes("503")
              ) {
                // Credentials verified via syncHash; preserve login even if backend quota is temporarily busy
                setConfig("dbsync", hash);
                dialogRef.close();
                dialogRef.remove();
              } else {
                setConfig("dbsync", "");
              }
            })
            .catch(() => {
              setConfig("dbsync", "");
            })
            .finally(() => {
              setLoading(false);
            });
        });
      })
      .catch((error) => {
        setStore((s) => {
          s.snackbar = t("login_auth_failed") + error.message;
        });
        setLoading(false);
      });
  };

  return (
    <dialog ref={dialogRef} class="displayer">
      <form onSubmit={handleSubmit}>
        <h4>{t("login_title")}</h4>
        <input
          onInput={(e) => setEmail(e.target.value)}
          type="email"
          placeholder={t("login_email_placeholder")}
          required
          autofocus
          disabled={loading()}
        />
        <input
          onInput={(e) => setPw(e.target.value)}
          type="password"
          placeholder={t("login_pw_placeholder")}
          required
          disabled={!email() || loading()}
        />
        <span>
          <Show when={email() && pw()}>
            <button type="submit" disabled={loading()}>
              {loading() ? t("login_syncing_btn") : t("login_enable_sync")}
            </button>
          </Show>
          <button
            type="button"
            onClick={() => {
              dialogRef.close();
              dialogRef.remove();
            }}
            class="ri-close-large-line"
            aria-label={t("login_cancel")}
            disabled={loading()}
          ></button>
        </span>
      </form>
    </dialog>
  );
}

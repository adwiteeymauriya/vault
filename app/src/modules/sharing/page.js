"use strict";

let token = "";
let generation = 0;
const reveal = document.getElementById("reveal");
const status = document.getElementById("status");
const result = document.getElementById("result");
const key = document.getElementById("key");
const value = document.getElementById("value");
const copy = document.getElementById("copy");
const unavailable = "This link is invalid, expired, revoked, or already used.";

function prepare() {
  generation++;
  token = window.location.hash.slice(1);
  if (window.location.hash) history.replaceState(null, "", location.pathname);
  key.textContent = "";
  value.textContent = "";
  result.hidden = true;
  const valid = /^dpshare_[A-Za-z0-9_-]{43}$/.test(token);
  reveal.hidden = !valid;
  reveal.disabled = !valid;
  status.textContent = valid
    ? "Revealing this secret uses one of the link’s available views."
    : unavailable;
}

prepare();
window.addEventListener("hashchange", prepare);

reveal.addEventListener("click", async () => {
  if (!token || reveal.disabled) return;
  reveal.disabled = true;
  const requestGeneration = generation;
  status.textContent = "Opening the secret…";
  try {
    const response = await fetch("/api/v1/secret-shares/redeem", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (generation !== requestGeneration) return;
    if (response.status === 404) {
      reveal.hidden = true;
      token = "";
      status.textContent = unavailable;
      return;
    }
    if (!response.ok) throw new Error("Unable to redeem");
    const { data } = await response.json();
    if (generation !== requestGeneration) return;
    key.textContent = data.key;
    value.textContent = data.value;
    token = "";
    reveal.hidden = true;
    result.hidden = false;
    const remaining = data.remainingViews ?? 0;
    status.textContent =
      remaining > 0
        ? `Secret revealed. ${remaining} ${remaining === 1 ? "view remains" : "views remain"} on this link.`
        : "Secret revealed. This link has no views left.";
    value.focus();
  } catch {
    if (generation !== requestGeneration) return;
    status.textContent =
      "Could not open the secret. If it was already opened, ask the sender for a new link.";
    reveal.disabled = false;
  }
});

copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(value.textContent);
    status.textContent = "Copied to clipboard.";
  } catch {
    status.textContent =
      "Could not copy automatically. Select and copy the value above.";
  }
});

window.addEventListener("pagehide", () => {
  generation++;
  token = "";
  value.textContent = "";
  key.textContent = "";
  result.hidden = true;
  reveal.hidden = true;
  status.textContent = unavailable;
});

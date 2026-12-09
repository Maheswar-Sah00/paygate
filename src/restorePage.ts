/** The page a seller lands on from a Restore link in an alert. It shows the CMC evidence and asks for one confirming tap. */
export interface RestorePageOptions {
  merchantName: string;
  symbol: string;
  status: string;
  reason: string;
  price: number | null;
  checks: Array<{ message: string; level: string }>;
  canRestore: boolean;
  error?: string;
  done?: boolean;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function restorePage(o: RestorePageOptions): string {
  const head = o.done
    ? `${esc(o.symbol)} is back in your checkout`
    : o.error
      ? "This link can't restore anything"
      : o.canRestore
        ? `Put ${esc(o.symbol)} back on sale?`
        : `${esc(o.symbol)} isn't ready to restore`;
  const body = o.done
    ? `<p>Agents are offered ${esc(o.symbol)} again from their next request. PayGate keeps checking it against CoinMarketCap and pulls it again if it slips.</p>`
    : o.error
      ? `<p>${esc(o.error)}</p>`
      : `<p>${esc(o.reason)}</p>
<ul>${o.checks.map((c) => `<li class="${esc(c.level)}">${esc(c.message)}</li>`).join("")}</ul>
${
  o.canRestore
    ? `<form method="post"><button type="submit">Restore ${esc(o.symbol)}</button></form><p class="note">Only you can do this. PayGate never puts a pulled coin back on its own.</p>`
    : `<p class="note">It is ${esc(o.status)}. PayGate needs several healthy CoinMarketCap readings in a row first.</p>`
}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${head} · PayGate</title>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..800&display=swap" rel="stylesheet">
<style>
:root{--paper:#e9eef3;--ink:#16213a;--soft:#55627a;--go:#17924f;--stop:#c7362d}
html{font-family:Archivo,system-ui,sans-serif;background:var(--paper);color:var(--ink)}body{margin:0}
main{max-width:560px;margin:10vh auto;padding:0 24px}
.brand{font-weight:800;color:var(--soft);font-variation-settings:"wdth" 70}
h1{font-variation-settings:"wdth" 75;font-weight:800;font-size:clamp(30px,6vw,46px);line-height:1.04;margin:6px 0 16px}
.price{font-size:20px;font-weight:700}
li{margin:4px 0}li.ok{color:var(--go)}li.watch{color:#8a6400}li.pause{color:var(--stop)}
button{font:inherit;font-weight:800;font-size:18px;border:0;border-radius:8px;padding:14px 22px;background:var(--ink);color:#fff;cursor:pointer}
:focus-visible{outline:3px solid #3861fb;outline-offset:2px}.note{color:var(--soft);font-size:14px}a{color:#3861fb}
</style></head><body><main>
<p class="brand">PayGate for ${esc(o.merchantName)}</p>
<h1>${head}</h1>
${o.price !== null ? `<p class="price">CoinMarketCap price: $${o.price.toFixed(4)}</p>` : ""}
${body}
<p><a href="/">Open the dashboard</a></p>
</main></body></html>`;
}

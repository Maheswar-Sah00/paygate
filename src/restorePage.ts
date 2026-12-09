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
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@300..700&display=swap" rel="stylesheet">
<style>
:root{--paper:#fafafa;--ink:#0a0a0a;--soft:#737373;--go:#0a0a0a;--stop:#d4231c}
html{font-family:Geist,system-ui,sans-serif;-webkit-font-smoothing:antialiased;background:var(--paper);color:var(--ink)}body{margin:0}
main{max-width:560px;margin:10vh auto;padding:0 24px}
.brand{font-weight:500;color:var(--soft)}
h1{font-weight:500;letter-spacing:-.035em;font-size:clamp(30px,6vw,46px);line-height:1.04;margin:6px 0 16px}
.price{font-size:20px;font-weight:400;letter-spacing:-.03em}
li{margin:4px 0}li.ok{color:var(--go)}li.watch{color:#404040}li.pause{color:var(--stop)}
button{font:inherit;font-weight:500;font-size:16px;border:0;border-radius:10px;padding:14px 22px;background:var(--ink);color:#fff;cursor:pointer}
:focus-visible{outline:2px solid #0a0a0a;outline-offset:2px}.note{color:var(--soft);font-size:14px}a{color:#0a0a0a}
</style></head><body><main>
<p class="brand">PayGate for ${esc(o.merchantName)}</p>
<h1>${head}</h1>
${o.price !== null ? `<p class="price">CoinMarketCap price: $${o.price.toFixed(4)}</p>` : ""}
${body}
<p><a href="/">Open the dashboard</a></p>
</main></body></html>`;
}

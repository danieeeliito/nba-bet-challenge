const SUPABASE_URL = "https://vlwreyncmvzqnfhlosgk.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_51mHL1OdySind152lXMBLg_gU30bgdA";
const configured = !SUPABASE_URL.includes("PEGA_AQUI") && !SUPABASE_ANON_KEY.includes("PEGA_AQUI");
const client = configured ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const $ = id => document.getElementById(id);
let currentUser = null, activeGame = null, legCount = 0, refreshTimer = null;

const fmt = d => new Date(d).toLocaleString("es-ES", {
  weekday: "short", day: "numeric", month: "short",
  hour: "2-digit", minute: "2-digit"
});

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

function toast(msg) {
  $("toast").textContent = msg;
  $("toast").classList.add("show");
  setTimeout(() => $("toast").classList.remove("show"), 2400);
}

function showAuth() {
  $("authView").classList.remove("hidden");
  $("appView").classList.add("hidden");
  $("logout").classList.add("hidden");
}

function showApp() {
  $("authView").classList.add("hidden");
  $("appView").classList.remove("hidden");
  $("logout").classList.remove("hidden");
}

function weekKey(d = new Date()) {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = x.getUTCDay() || 7;
  x.setUTCDate(x.getUTCDate() + 4 - day);
  const year = x.getUTCFullYear();
  const first = new Date(Date.UTC(year, 0, 1));
  return `${year}-S${String(Math.ceil((((x - first) / 86400000) + 1) / 7)).padStart(2, "0")}`;
}

function switchTab(tab) {
  ["games", "mybets", "standings", "history"].forEach(t => {
    $(t + "Tab").classList.toggle("hidden", t !== tab);
  });

  document.querySelectorAll(".tab").forEach(b => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });

  if (tab === "mybets") loadMyBets();
}

document.querySelectorAll(".tab").forEach(b => {
  b.addEventListener("click", () => switchTab(b.dataset.tab));
});

async function init() {
  if (!configured) {
    $("setupNotice").classList.remove("hidden");
    $("authMsg").textContent = "Configura Supabase para empezar.";
    return;
  }

  const { data: { session } } = await client.auth.getSession();

  if (session) {
    currentUser = session.user;
    await enterApp();
  }

  client.auth.onAuthStateChange(async (_event, session) => {
    currentUser = session?.user || null;
    if (currentUser) await enterApp();
    else showAuth();
  });
}

async function auth(mode) {
  const email = $("email").value.trim();
  const password = $("password").value;

  if (!email || !password) {
    $("authMsg").textContent = "Introduce correo y contraseña.";
    return;
  }

  $("authMsg").textContent = "Conectando…";

  const result = mode === "login"
    ? await client.auth.signInWithPassword({ email, password })
    : await client.auth.signUp({ email, password });

  $("authMsg").textContent = result.error
    ? result.error.message
    : (mode === "signup"
      ? "Cuenta creada. Si está activada la confirmación, revisa tu correo."
      : "Acceso correcto.");
}

$("loginBtn").onclick = () => auth("login");
$("signupBtn").onclick = () => auth("signup");

$("logout").onclick = async () => {
  clearInterval(refreshTimer);
  await client.auth.signOut();
  showAuth();
};

async function enterApp() {
  showApp();
  $("hello").textContent = currentUser.email;
  $("weekLabel").textContent = weekKey();

  await Promise.all([
    loadGames(),
    loadMyBets(),
    loadStandings(),
    loadHistory()
  ]);

  clearInterval(refreshTimer);

  refreshTimer = setInterval(() => {
    loadGames();
    loadMyBets();
    loadStandings();
  }, 30000);
}

async function loadGames() {
  const { data: games, error } = await client
    .from("games")
    .select("*")
    .order("starts_at", { ascending: true })
    .limit(40);

  if (error) {
    $("gamesList").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    return;
  }

  if (!games?.length) {
    $("gamesList").innerHTML =
      '<div class="empty">Todavía no hay partidos cargados. Añade los encuentros en la tabla <b>games</b> de Supabase.</div>';
    return;
  }

  const { data: statuses } = await client.rpc("get_game_bet_status", {
    p_game_ids: games.map(g => g.id)
  });

  const statusMap = Object.fromEntries(
    (statuses || []).map(s => [s.game_id, s])
  );

  const { data: myBets, error: myBetsError } = await client.rpc(
    "get_my_game_bets",
    { p_game_ids: games.map(g => g.id) }
  );

  if (myBetsError) {
    $("gamesList").innerHTML =
      `<div class="empty">No se pudieron cargar tus apuestas: ${esc(myBetsError.message)}</div>`;
    return;
  }

  const myMap = Object.fromEntries(
    (myBets || []).map(b => [b.game_id, b])
  );

  $("gamesList").innerHTML = games.map(g => {
    const started = new Date(g.starts_at) <= new Date();
    const st = statusMap?.[g.id] || {};
    const mine = myMap[g.id];

    let reveal = started
      ? "Las apuestas ya son visibles"
      : (st.other_submitted ? "El otro jugador ya ha apostado" : "");

    return `
      <article class="game" style="${mine ? "filter:grayscale(1);opacity:.55;" : ""}">
        <div class="game-top">
          <span class="eyebrow">${esc(g.league || "NBA")}</span>
          <span class="status ${started ? "locked" : ""}">
            ${started ? "EN JUEGO / INICIADO" : "PRÓXIMO"}
          </span>
        </div>

        <div class="teams">
          ${esc(g.away_team)}
          <span style="color:#7d8aa0"> @ </span>
          ${esc(g.home_team)}
        </div>

        <div class="game-meta">
          <span>${fmt(g.starts_at)}</span>
          <span>${mine
            ? "YA HAS APOSTADO · Cuota: " + Number(mine.odds).toFixed(2) + "x"
            : "Aún no has apostado"}
          </span>
        </div>

        ${reveal ? `<div class="small-note">${esc(reveal)}</div>` : ""}

        ${started
          ? '<div class="small-note">Las apuestas de ambos quedan reveladas automáticamente al consultar el partido.</div>'
          : ""}

        <div class="game-actions">
          <button
            class="${mine || started ? "secondary" : "primary"}"
            ${mine || started ? "disabled" : ""}
            onclick="openBet('${g.id}','${esc(g.away_team)} @ ${esc(g.home_team)}','${g.starts_at}')">
            ${mine ? "YA HAS APOSTADO" : started ? "Partido iniciado" : "Crear apuesta"}
          </button>
        </div>

        <div id="reveal-${g.id}"></div>
      </article>
    `;
  }).join("");

  for (const g of games) {
    if (new Date(g.starts_at) <= new Date()) {
      await loadRevealed(g.id);
    }
  }
}

async function loadMyBets() {
  const target = $("myBetsList");
  if (!target) return;

  target.innerHTML = '<div class="empty">Cargando tus apuestas…</div>';

  const { data, error } = await client.rpc("get_my_bets");

  if (error) {
    target.innerHTML =
      `<div class="empty">No se pudieron cargar tus apuestas: ${esc(error.message)}</div>`;
    return;
  }

  // Solo ocultamos las apuestas cuyo partido esté marcado como terminado.
  // Las apuestas y sus datos permanecen guardados en Supabase.
  const activeBets = (data || []).filter(
    bet => bet.game_status !== "finished"
  );

  if (!activeBets.length) {
    target.innerHTML =
      '<div class="empty">Todavía no tienes apuestas pendientes o en juego.</div>';
    return;
  }

  target.innerHTML = activeBets.map(bet => {
    const status = bet.game_status === "live"
      ? "EN JUEGO"
      : new Date(bet.starts_at) <= new Date()
        ? "EN JUEGO / INICIADO"
        : "PRÓXIMO";

    let legs = bet.legs;

    if (typeof legs === "string") {
      try {
        legs = JSON.parse(legs);
      } catch {
        legs = [];
      }
    }

    if (!Array.isArray(legs)) legs = [];

    const selections = legs.map(leg => `
      <div class="bet-row">
        <span>${esc(leg.selection)}</span>
        <b>${Number(leg.odds).toFixed(2)}x</b>
      </div>
    `).join("");

    return `
      <article class="game">
        <div class="game-top">
          <span class="eyebrow">${esc(bet.league || "NBA")}</span>
          <span class="status">${status}</span>
        </div>

        <div class="teams">
          ${esc(bet.away_team)}
          <span style="color:#7d8aa0"> @ </span>
          ${esc(bet.home_team)}
        </div>

        <div class="game-meta">
          <span>${fmt(bet.starts_at)}</span>
          <span>Cuota total: <b>${Number(bet.odds).toFixed(2)}x</b></span>
        </div>

        <div class="small-note">Tus selecciones</div>
        ${selections || '<div class="small-note">No hay detalles de selecciones.</div>'}
      </article>
    `;
  }).join("");
}

async function loadRevealed(gameId) {
  const { data, error } = await client.rpc("get_revealed_bets", {
    p_game_id: gameId
  });

  if (error || !data?.length) return;

  const target = $("reveal-" + gameId);
  if (!target) return;

  target.innerHTML = data.map(b => `
    <div class="bet-row">
      <span>${esc(b.player_name)}</span>
      <b>${Number(b.odds).toFixed(2)}x · ${esc(b.status)}</b>
    </div>
  `).join("");
}

window.openBet = (id, title, start) => {
  activeGame = id;
  legCount = 0;
  $("dialogGameTitle").textContent = title;
  $("dialogDeadline").textContent =
    "Cierre: " + fmt(start) + " · No podrás modificarla después de enviarla.";

  $("legs").innerHTML = "";
  addLeg();
  $("betMsg").textContent = "";
  $("betDialog").showModal();
};

function addLeg() {
  legCount++;

  const row = document.createElement("div");
  row.className = "leg";

  row.innerHTML = `
    <input class="selection" placeholder="Selección (ej. Tatum 20+ puntos)" maxlength="140">
    <input class="odd" type="number" min="1.01" step="0.01" placeholder="Cuota" inputmode="decimal">
  `;

  row.querySelectorAll("input").forEach(i => {
    i.addEventListener("input", calcOdds);
  });

  $("legs").appendChild(row);
  calcOdds();
}

$("addLeg").onclick = addLeg;

function calcOdds() {
  let total = 1;
  let valid = true;

  document.querySelectorAll("#legs .odd").forEach(i => {
    const n = Number(i.value);
    if (!n || n < 1.01) valid = false;
    else total *= n;
  });

  $("totalOdds").textContent = valid ? total.toFixed(2) : "—";
}

$("submitBet").onclick = async () => {
  const rows = [...document.querySelectorAll("#legs .leg")].map(r => ({
    selection: r.querySelector(".selection").value.trim(),
    odds: Number(r.querySelector(".odd").value)
  }));

  if (!rows.length || rows.some(x =>
    !x.selection || !Number.isFinite(x.odds) || x.odds < 1.01
  )) {
    $("betMsg").textContent =
      "Completa cada selección y su cuota (mínimo 1,01).";
    return;
  }

  const odds = rows.reduce((a, x) => a * x.odds, 1);

  $("submitBet").disabled = true;
  $("betMsg").textContent = "Bloqueando apuesta…";

  const { error } = await client.rpc("submit_bet", {
    p_game_id: activeGame,
    p_legs: rows,
    p_odds: Number(odds.toFixed(4))
  });

  $("submitBet").disabled = false;

  if (error) {
    $("betMsg").textContent = error.message;
    return;
  }

  $("betDialog").close();
  toast("Apuesta bloqueada");

  await Promise.all([loadGames(), loadMyBets()]);
};

async function loadStandings() {
  const { data, error } = await client.rpc("get_weekly_standings", {
    p_week: weekKey()
  });

  if (error) {
    $("standings").innerHTML =
      `<div class="empty">${esc(error.message)}</div>`;
    return;
  }

  if (!data?.length) {
    $("standings").innerHTML =
      '<div class="empty">Aún no hay puntos esta semana.</div>';
    return;
  }

  $("standings").innerHTML = data.map((p, i) => `
    <div class="player">
      <div>
        <b>${esc(p.player_name)}</b>
        <div class="sub">
          ${i === 0 ? "En cabeza" : "Clasificación semanal"}
          · Mejor cuota ganadora:
          ${p.best_winning_odds
            ? Number(p.best_winning_odds).toFixed(2) + "x"
            : "—"}
        </div>
      </div>
      <div class="points">${Number(p.points).toFixed(2)}</div>
    </div>
  `).join("");
}

async function loadHistory() {
  const { data, error } = await client
    .from("weekly_winners")
    .select("*")
    .order("week_key", { ascending: false })
    .limit(30);

  if (error) {
    $("history").innerHTML =
      `<div class="empty">${esc(error.message)}</div>`;
    return;
  }

  $("history").innerHTML = data?.length
    ? data.map(w => `
      <div class="player">
        <div>
          <b>${esc(w.player_name)}</b>
          <div class="sub">${esc(w.week_key)}</div>
        </div>
        <span class="status">GANADOR · 20 €</span>
      </div>
    `).join("")
    : '<div class="empty">El palmarés aparecerá cuando se registren los primeros ganadores.</div>';
}

$("refreshBtn").onclick = () => {
  loadGames();
  loadStandings();
  loadMyBets();
  toast("Actualizado");
};

init();

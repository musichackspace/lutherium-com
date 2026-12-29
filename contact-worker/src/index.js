/* Relais du formulaire de contact de leclosdesclefs.com.

   Le site est statique (GitHub Pages) : il ne peut pas porter d'identifiants.
   Il poste la demande en JSON ici, et ce Worker l'envoie par le SMTP Mailgun
   (EU, domaine mail.musichackspace.org), avec Reply-To sur l'adresse du
   visiteur pour qu'il suffise de repondre au message. */

import { WorkerMailer } from "worker-mailer";

/* Champs attendus, dans l'ordre du message, avec leur libelle. */
const FIELDS = [
  ["evenement", "Événement"],
  ["date", "Date souhaitée"],
  ["invites", "Invités"],
  ["chambres", "Chambres sur place"],
  ["nom", "Nom"],
  ["email", "E-mail"],
  ["telephone", "Téléphone"],
  ["langue", "Langue du site"],
];

/* Inscription au stage de judo (stage-judo/), reconnue a son champ « formulaire ». */
const JUDO_FIELDS = [
  ["statut", "Status"],
  ["role", "Coming as"],
  ["nom", "Name"],
  ["email", "Email"],
  ["telephone", "Phone"],
  ["club", "Club"],
  ["grade", "Grade"],
  ["participation", "Weekend fee"],
  ["samedi_apres_midi", "Saturday afternoon session"],
  ["transport", "Travel"],
  ["liste_publique", "Happy to appear in \"Who's coming\""],
  ["hebergement", "Room"],
  ["nuits", "Nights"],
  ["partage_avec", "Share with"],
  ["petits_dejeuners", "Breakfasts"],
  ["regime", "Diet"],
  ["allergies", "Allergies / details"],
  ["total_estime", "Estimated total (fee + room + breakfasts)"],
  ["langue", "Site language"],
];

/* Le formulaire envoie ses valeurs en francais (elles ne changent pas avec la langue) :
   on les traduit pour l'e-mail, qui est en anglais. Une valeur inconnue passe telle quelle. */
const JUDO_EN = {
  "Réservation": "Booking", "Intéressé(e)": "Interested",
  "Judoka": "Judoka", "Accompagnant(e)": "Plus-one",
  "Accompagnant(e) : sans frais de stage": "Plus-one: no weekend fee",
  "Oui": "Yes", "Non": "No", "Je ne sais pas encore": "Not sure yet",
  "Eurostar et train": "Eurostar and train", "Voiture (je peux prendre des passagers)": "Car (can take passengers)",
  "Voiture (complète)": "Car (full)", "Je cherche un covoiturage": "Looking for a car-share", "Autre": "Other",
  "Chambre partagée": "Shared room", "Chambre individuelle": "Single room", "Pas d'hébergement": "No room",
  "Vendredi 26": "Friday 26", "Samedi 27": "Saturday 27", "Dimanche 28": "Sunday 28",
  "Aucune": "None", "Aucun": "None",
  "Végétarien": "Vegetarian", "Végan": "Vegan", "Pescétarien": "Pescatarian", "Sans porc": "No pork",
  "Halal": "Halal", "Casher": "Kosher", "Autre (voir précisions)": "Other (see details)",
};
const toEn = v => v.split(", ").map(x => JUDO_EN[x] || x).join(", ");
/* Total recalcule ici a partir des reponses (memes tarifs que stage-judo/index.html),
   avec le detail : la chambre se paie par nuit. Ex. « £120 (£50 + 2 × £30 + 1 × £10) ». */
const JUDO_FEE = 50, BREAKFAST = 10;
const ROOM_RATE = { "Chambre partagée": 30, "Chambre individuelle": 50 };
function judoTotal(c) {
  const list = v => (v || "").split(", ").filter(x => x && x !== "Aucune" && x !== "Aucun");
  const fee = c.role === "Accompagnant(e)" ? 0 : JUDO_FEE;
  const rate = ROOM_RATE[c.hebergement] || 0;
  const nights = rate ? list(c.nuits).length : 0;
  const bfs = list(c.petits_dejeuners).length;
  const parts = [];
  if (fee) parts.push(`£${fee}`);
  if (nights) parts.push(`${nights} × £${rate}`);
  if (bfs) parts.push(`${bfs} × £${BREAKFAST}`);
  const total = fee + nights * rate + bfs * BREAKFAST;
  return parts.length > 1 ? `£${total} (${parts.join(" + ")})` : `£${total}`;
}
const MAX_FIELD = 300;
const MAX_MESSAGE = 5000;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/* « Qui vient ? » : liste publique du stage, dans le KV JUDO.
   Une cle par personne (empreinte de l'e-mail), les donnees dans les metadonnees :
   prenom + initiale, statut, role. Rien d'autre n'est garde. */
const MAX_PEOPLE = 200;

async function personKey(email) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.toLowerCase()));
  return "p:" + [...new Uint8Array(buf)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}

/* « Jean-Baptiste Thiebaut » -> « Jean-Baptiste T. » */
function shortName(nom) {
  const parts = nom.replace(/[<>]/g, "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  const first = parts[0].slice(0, 30);
  return parts.length > 1 ? `${first} ${parts[parts.length - 1][0].toUpperCase()}.` : first;
}

async function updateList(env, clean) {
  if (!env.JUDO) return;
  const key = await personKey(clean.email);
  if (clean.liste_publique !== "Oui") {        /* pas (ou plus) d'accord : on retire */
    await env.JUDO.delete(key);
    return;
  }
  const prev = await env.JUDO.getWithMetadata(key);
  if (!prev.metadata) {
    const n = await env.JUDO.list({ prefix: "p:", limit: MAX_PEOPLE });
    if (n.keys.length >= MAX_PEOPLE) return;
  }
  let status = clean.statut === "Intéressé(e)" ? "interested" : "booked";
  if (prev.metadata && prev.metadata.status === "paid") status = "paid";   /* deja paye : on garde */
  const metadata = {
    name: shortName(clean.nom),
    status,
    role: clean.role === "Accompagnant(e)" ? "plus-one" : "judoka",
    ts: new Date().toISOString().slice(0, 10),
  };
  await env.JUDO.put(key, "", { metadata });
}

/* Copie de chaque inscription au stage dans une feuille Google (script Apps Script
   publie en application web, voir google-sheet.gs). Tout, y compris les personnes
   qui ne veulent pas figurer sur la liste publique. Un echec ici ne bloque rien :
   l'e-mail est deja parti. */
async function appendToSheet(env, clean, message) {
  if (!env.SHEET_URL || !env.SHEET_SECRET) return;
  const headers = ["Received", ...JUDO_FIELDS.map(([, label]) => label), "Message"];
  const row = [
    new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC",
    ...JUDO_FIELDS.map(([k]) => (clean[k] ? toEn(clean[k]) : "")),
    message || "",
  ];
  const res = await fetch(env.SHEET_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret: env.SHEET_SECRET, headers, row }),
    redirect: "follow",
  });
  const out = await res.text();
  if (!res.ok || !out.includes('"ok":true')) throw new Error(`sheet ${res.status}: ${out.slice(0, 200)}`);
}

/* Accuse de reception envoye a la personne qui s'inscrit, dans la langue du site :
   recapitulatif de ses reponses et lien du groupe WhatsApp (secret WHATSAPP_URL,
   jamais publie sur la page). La confirmation avec les coordonnees bancaires
   reste envoyee a la main. Reponse -> JUDO_TO_EMAIL. */
const JUDO_FR_LABELS = {
  statut: "Statut", role: "Vous venez en tant que", nom: "Nom", email: "E-mail", telephone: "Téléphone",
  club: "Club", grade: "Grade", participation: "Frais de stage", samedi_apres_midi: "Séance du samedi après-midi",
  transport: "Trajet", liste_publique: "Affiché(e) dans « Qui vient ? »", hebergement: "Chambre", nuits: "Nuits",
  partage_avec: "Partage avec", petits_dejeuners: "Petits-déjeuners", regime: "Régime",
  allergies: "Allergies / précisions", total_estime: "Total estimé (stage + chambre + petits-déjeuners)",
};

function ackEmail(env, clean, message) {
  const fr = !String(clean.langue || "fr").toLowerCase().startsWith("en");
  const first = (clean.nom.trim().split(/\s+/)[0] || "").slice(0, 40);
  const interested = clean.statut === "Intéressé(e)";
  const recap = JUDO_FIELDS.filter(([k]) => clean[k] && k !== "langue")
    .map(([k, label]) => fr ? `${JUDO_FR_LABELS[k] || label} : ${clean[k]}` : `${label}: ${toEn(clean[k])}`)
    .join("\n") + (message ? `\n\nMessage${fr ? " " : ""}:\n${message}` : "");
  const wa = env.WHATSAPP_URL;
  const text = fr ? [
    `Bonjour ${first},`, "",
    interested
      ? "Merci pour votre intérêt pour le stage de judo du 26 au 28 février 2027 au Clos des Clefs. Nous vous tiendrons au courant."
      : "Merci, votre inscription au stage de judo du 26 au 28 février 2027 au Clos des Clefs est bien reçue. Nous vous enverrons la confirmation de réservation, avec les coordonnées bancaires pour le paiement, dans les prochains jours.",
    ...(wa ? ["", "Annonces, covoiturages et questions : rejoignez le groupe WhatsApp du week-end :", wa] : []),
    "", "Vos réponses :", recap, "",
    "Une correction ou une question ? Répondez simplement à cet e-mail.", "",
    "À bientôt sur le tatami,", "Le Clos des Clefs", "https://leclosdesclefs.com/stage-judo/",
  ] : [
    `Hello ${first},`, "",
    interested
      ? "Thank you for your interest in the judo weekend, 26 – 28 February 2027, at Le Clos des Clefs. We'll keep you posted."
      : "Thank you, we've received your registration for the judo weekend, 26 – 28 February 2027, at Le Clos des Clefs. We'll send your booking confirmation, with the bank details for payment, in the next few days.",
    ...(wa ? ["", "Announcements, car-shares and questions: join the weekend's WhatsApp group:", wa] : []),
    "", "Your answers:", recap, "",
    "Anything to correct, or a question? Just reply to this email.", "",
    "See you on the mat,", "Le Clos des Clefs", "https://leclosdesclefs.com/stage-judo/?lang=en",
  ];
  return {
    subject: fr ? "Stage de judo, 26 – 28 février 2027 : inscription reçue" : "Judo weekend, 26 – 28 February 2027: registration received",
    text: text.join("\n") + "\n",
  };
}

async function listPeople(env) {
  if (!env.JUDO) return [];
  const out = await env.JUDO.list({ prefix: "p:", limit: MAX_PEOPLE });
  return out.keys.map(k => k.metadata).filter(m => m && m.name)
    .sort((a, b) => (a.ts || "").localeCompare(b.ts || ""));
}

function cors(origin, env) {
  const allowed = env.ALLOWED_ORIGINS.split(",").map(s => s.trim());
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function json(status, body, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/* Pas de retour a la ligne dans ce qui part en en-tete (objet, noms). */
const oneLine = s => String(s).replace(/[\r\n]+/g, " ").trim();

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const headers = cors(origin, env);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

    /* Liste publique du stage de judo : lecture seule, ouverte a tous. */
    if (request.method === "GET" && new URL(request.url).pathname === "/judo/participants") {
      const people = await listPeople(env);
      return json(200, { people }, {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=30",
      });
    }
    if (request.method !== "POST") return json(405, { ok: false, error: "method" }, headers);

    /* Seul le site peut poster ici : un navigateur envoie toujours Origin. */
    const allowed = env.ALLOWED_ORIGINS.split(",").map(s => s.trim());
    if (!allowed.includes(origin)) return json(403, { ok: false, error: "origin" }, headers);

    let data;
    try {
      data = await request.json();
    } catch {
      return json(400, { ok: false, error: "json" }, headers);
    }
    if (!data || typeof data !== "object") return json(400, { ok: false, error: "json" }, headers);

    /* Champ piege, invisible pour un humain : on fait comme si tout allait bien. */
    if (data.site_web) return json(200, { ok: true }, headers);

    const judo = data.formulaire === "Stage judo";
    const fields = judo ? JUDO_FIELDS : FIELDS;

    const clean = {};
    for (const [k] of fields) {
      if (data[k] != null) clean[k] = oneLine(data[k]).slice(0, MAX_FIELD);
    }
    const message = String(data.message || "").trim().slice(0, MAX_MESSAGE);
    if (judo) clean.total_estime = judoTotal(clean);

    if (!clean.nom || !clean.email || !EMAIL_RE.test(clean.email)) {
      return json(422, { ok: false, error: "missing" }, headers);
    }

    const lines = judo
      ? fields.filter(([k]) => clean[k]).map(([k, label]) => `${label}: ${toEn(clean[k])}`)
      : fields.filter(([k]) => clean[k]).map(([k, label]) => `${label} : ${clean[k]}`);
    const text = lines.join("\n") + (message ? `\n\nMessage${judo ? "" : " "}:\n${message}\n` : "\n");
    const subject = judo
      ? ["Judo weekend", clean.statut && toEn(clean.statut), clean.role && toEn(clean.role), clean.nom].filter(Boolean).join(" — ")
      : ["Le Clos des Clefs", clean.evenement || "Demande", clean.date, clean.nom]
          .filter(Boolean).join(" — ");

    const smtp = {
      host: env.MAILGUN_SMTP_HOST,
      port: Number.parseInt(env.MAILGUN_SMTP_PORT, 10),
      secure: false,
      startTls: true,
      credentials: { username: env.MAILGUN_SMTP_USER, password: env.MAILGUN_SMTP_PASSWORD },
      authType: "plain",
    };

    try {
      await WorkerMailer.send(
        smtp,
        {
          from: { name: env.CONTACT_FROM_NAME, email: env.CONTACT_FROM_EMAIL },
          to: (judo && env.JUDO_TO_EMAIL) || env.CONTACT_TO_EMAIL,
          reply: { name: clean.nom, email: clean.email },
          subject,
          text,
        },
      );
    } catch (err) {
      console.error("contact: send failed", err && err.message);
      return json(502, { ok: false, error: "send" }, headers);
    }

    /* Apres l'envoi : mise a jour de « Qui vient ? » (un echec ici ne bloque pas l'inscription). */
    if (judo) {
      try { await updateList(env, clean); }
      catch (err) { console.error("judo: list update failed", err && err.message); }
      ctx.waitUntil(appendToSheet(env, clean, message)
        .catch(err => console.error("judo: sheet append failed", err && err.message)));
      const ack = ackEmail(env, clean, message);
      ctx.waitUntil(WorkerMailer.send(smtp, {
        from: { name: env.CONTACT_FROM_NAME, email: env.CONTACT_FROM_EMAIL },
        to: { name: clean.nom, email: clean.email },
        reply: { name: env.CONTACT_FROM_NAME, email: env.JUDO_TO_EMAIL || env.CONTACT_TO_EMAIL },
        subject: ack.subject,
        text: ack.text,
      }).catch(err => console.error("judo: acknowledgement failed", err && err.message)));
    }

    return json(200, { ok: true }, headers);
  },
};

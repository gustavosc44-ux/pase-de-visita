// Lectura con IA (Claude) de fotos de papeletas, resúmenes de caso y laboratorios.
// La clave de Anthropic vive como secreto del proyecto (ANTHROPIC_API_KEY), nunca en la app.
// Solo atiende a quien tenga acceso al "baúl" (dueño o invitado activo) — lo verifica pv_can_ai.
import Anthropic from "npm:@anthropic-ai/sdk";

const SB_URL = Deno.env.get("SUPABASE_URL") ?? "https://bsadwwrtioglnzzxrgxh.supabase.co";
const PUB = "sb_publishable_v4ENbu5V61Mma8KJxypjeQ_SNOrVkgt"; // clave pública (la misma que usa la app)
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const LAB_KEYS = ["gb","neu","hb","hto","plq","glu","bun","cr","na","k","cl","ca","mg","p","bt","bd","bi","ast","alt","fa","ggt","alb","amil","lip","tp","tpt","inr","fib","pcr","pct","vsg","lact"];
const S = { type: "string" };
const obj = (props: Record<string, unknown>) =>
  ({ type: "object", properties: props, required: Object.keys(props), additionalProperties: false });
const strs = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, S]));

const SCHEMA = obj({
  ...strs(["nombre","edad","sexo","estadoCivil","ocupacion","origen","residencia","registro","fechaIngreso",
           "mc","hea","antMed","antQx","antTrauma","antGineco","antAlerg","examen","peso","talla",
           "labsFecha","labsOtros","icIngreso","dieta","plan","dudas"]),
  go: obj(strs(["g","p","c","a","fur","ciclo"])),
  sv: obj(strs(["pa","fc","fr","temp","sat","glu"])),
  labs: obj(strs(LAB_KEYS)),
  labsExtra: { type: "array", items: obj(strs(["n","v"])) },
  antibioticos: { type: "array", items: obj(strs(["nombre","inicio"])) },
  soluciones: { type: "array", items: obj(strs(["s","v"])) },
  medicamentos: { type: "array", items: S },
});

const SYSTEM = `Eres un asistente que transcribe documentos clínicos en español (papeletas, notas de ingreso, resúmenes de caso, hojas de laboratorio), muchas veces escritos a mano, para llenar la ficha de una paciente en una app de pase de visita de un servicio de cirugía.

Reglas:
- Transcribe con fidelidad. NO inventes ni deduzcas datos que no estén escritos. Si un dato no aparece, deja la cadena vacía "".
- Conserva las abreviaturas médicas tal como están (HTA, DM2, FID, NPO, etc.). Corrige solo la ortografía obvia de la transcripción.
- Si una palabra o número no se lee con seguridad, escribe tu mejor lectura seguida de [?] y explícalo en "dudas".
- Fechas en formato AAAA-MM-DD. Si falta el año, usa el año de la fecha de hoy que se te indica.
- sexo: "F" o "M" (o "" si no se sabe). estadoCivil: Soltera, Casada, Unida, Divorciada o Viuda (o ""). go.ciclo: Regulares, Irregulares o Menopausia (o "").
- go: números de gestas, partos, cesáreas y abortos; go.fur = fecha de última regla.
- sv: signos vitales DE INGRESO; pa como "120/80"; temp en °C con punto decimal.
- peso en kg y talla en cm, solo el número.
- labs: solo el número, con punto decimal y sin unidades ni separador de miles (ej. GB 15,800 → "15800"; Hb 12,1 → "12.1"; plaquetas 310 mil → "310000"). Claves: gb=glóbulos blancos/leucocitos, neu=neutrófilos %, hb=hemoglobina, hto=hematocrito, plq=plaquetas, glu=glucosa, bun=nitrógeno de urea, cr=creatinina, na, k, cl, ca, mg, p=fósforo, bt/bd/bi=bilirrubina total/directa/indirecta (solo si viene escrita; no la calcules), ast=TGO, alt=TGP, fa=fosfatasa alcalina, ggt, alb=albúmina, amil=amilasa, lip=lipasa, tp, tpt, inr, fib=fibrinógeno, pcr=proteína C reactiva, pct=procalcitonina, vsg, lact=lactato. Otros laboratorios van en labsExtra (n = nombre, v = valor con unidad si la tiene). labsFecha = fecha en que se tomaron, si aparece.
- labsOtros: estudios de imagen u otros resultados en texto (USG, TAC, RX…).
- antibioticos: nombre con dosis y vía; inicio = fecha de inicio si aparece. Otros fármacos (analgésicos, protectores gástricos, etc.) van en medicamentos, uno por elemento. Soluciones IV en soluciones (s = solución, v = velocidad).
- icIngreso: impresiones clínicas / diagnósticos.
- dudas: lista breve de lo que no se pudo leer bien o que conviene verificar (vacío si todo se leyó bien).`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "metodo" }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "formato" }, 400); }
  const { vault, auth, mode, images = [], text = "", today = "" } = body ?? {};
  if (typeof vault !== "string" || vault.length !== 64) return json({ error: "sin_acceso" }, 403);
  if (!Array.isArray(images) || images.length > 6 || images.some((d: unknown) => typeof d !== "string" || d.length > 7_000_000))
    return json({ error: "imagenes" }, 400);
  if (typeof text !== "string" || text.length > 30000) return json({ error: "texto" }, 400);
  if (!images.length && !text.trim()) return json({ error: "vacio" }, 400);

  const chk = await fetch(`${SB_URL}/rest/v1/rpc/pv_can_ai`, {
    method: "POST",
    headers: { apikey: PUB, Authorization: "Bearer " + PUB, "Content-Type": "application/json" },
    body: JSON.stringify({ p_vault: vault, p_auth: typeof auth === "string" ? auth : null }),
  });
  if (!chk.ok || (await chk.json()) !== true) return json({ error: "sin_acceso" }, 403);

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json({ error: "falta_clave" }, 503);
  const client = new Anthropic({ apiKey });

  const task = mode === "labs"
    ? "Transcribe SOLO los resultados de laboratorio (y su fecha) de estas imágenes/texto. Deja vacíos los demás campos."
    : "Transcribe este resumen de caso / papeleta y acomoda cada dato en su campo.";
  const content: any[] = images.map((d: string) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: d } }));
  content.push({ type: "text", text: `Fecha de hoy: ${String(today).slice(0, 10)}.\n${task}${text.trim() ? "\n\nTexto pegado por el médico:\n" + text : ""}` });

  try {
    const resp: any = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content }],
    } as any);
    if (resp.stop_reason === "refusal") return json({ error: "rechazo" }, 422);
    if (resp.stop_reason === "max_tokens") return json({ error: "incompleto" }, 502);
    const out = (resp.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    let data;
    try { data = JSON.parse(out); } catch { return json({ error: "formato_ia" }, 502); }
    return json({ ok: true, data, model: resp.model, usage: resp.usage ? { in: resp.usage.input_tokens, out: resp.usage.output_tokens } : null });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "clave_invalida" }, 503);
    if (e instanceof Anthropic.PermissionDeniedError) return json({ error: "clave_sin_permiso" }, 503);
    if (e instanceof Anthropic.RateLimitError) return json({ error: "limite" }, 429);
    if (e instanceof Anthropic.BadRequestError) return json({ error: "solicitud", detalle: String(e.message).slice(0, 300) }, 400);
    if (e instanceof Anthropic.APIError) return json({ error: "anthropic", status: e.status, detalle: String(e.message).slice(0, 300) }, 502);
    return json({ error: "red", detalle: String((e as Error)?.message ?? e).slice(0, 200) }, 502);
  }
});

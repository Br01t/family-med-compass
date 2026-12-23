/** Scarica le foto dai bucket privati nella cartella indicata. Usato da backup.sh. */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, normalize, sep } from "node:path";

const base = process.env.SUPABASE_URL?.replace(/\/+$/, "");
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const out = process.argv[2];
if (!base || !key || !out) throw new Error("Servono SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e la cartella");
const headers = { Authorization: `Bearer ${key}`, apikey: key };

async function call(path, init = {}) {
  const response = await fetch(`${base}/storage/v1/${path}`, {
    ...init,
    headers: { ...headers, "Content-Type": "application/json" },
  });
  if (!response.ok) throw new Error(`Storage ${path.split("/")[1]}: errore ${response.status}`);
  return response;
}

async function* files(bucket, prefix = "") {
  for (let offset = 0; ; offset += 1000) {
    const body = JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
    const rows = await (await call(`object/list/${bucket}`, { method: "POST", body })).json();
    for (const row of rows) {
      const path = prefix ? `${prefix}/${row.name}` : row.name;
      if (row.id) yield path;
      else yield* files(bucket, path); // senza id è una cartella
    }
    if (rows.length < 1000) return;
  }
}

let count = 0;
for (const bucket of ["therapy-photos", "caregiver-avatars"]) {
  for await (const path of files(bucket)) {
    const target = normalize(join(out, bucket, path));
    if (!target.startsWith(normalize(out) + sep)) throw new Error("Percorso non valido");
    const data = await (await call(`object/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}`)).arrayBuffer();
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(data));
    count++;
  }
}
console.log(`Foto salvate: ${count}`);

// Arma public/widget.json para el widget de DATERO en el celular: seguidores por red y vistas de los últimos 3 reels.
//
//   node armar.mjs             en GitHub Actions: las claves vienen de los secrets (variables de entorno)
//   node armar.mjs --local     en la PC: las claves salen de "Departamento de video/.credenciales"
//   node armar.mjs --preparar  en la PC, una sola vez: cifra el permiso de TikTok en datos/tiktok_token.enc y
//                              escribe en .credenciales/SECRETS_GITHUB.txt lo que hay que pegar en el repo
//
// Lee las redes por API, sin depender de la PC. Instagram y TikTok: seguidores y reels; YouTube: solo suscriptores.
// Un reel sale en Instagram y TikTok con el mismo texto: se juntan por ese texto (o, si no coincide, por la hora).
// El archivo publicado solo tiene cifras, títulos y links públicos: ninguna clave ni dato personal.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const CREDENCIALES = path.join(AQUI, '..', 'Departamento de video', '.credenciales')
const TOKEN_TT = path.join(AQUI, 'datos', 'tiktok_token.enc')
const SALIDA = path.join(AQUI, 'public', 'widget.json')
const ZONA = 'America/Argentina/Buenos_Aires'
const LOCAL = process.argv.includes('--local') || process.argv.includes('--preparar')

// ---------- claves ----------
function leerLocal(nombre) { return fs.readFileSync(path.join(CREDENCIALES, nombre), 'utf8').trim() }
function claves() {
  if (!LOCAL) return process.env
  const yt = JSON.parse(leerLocal('youtube_cliente.json')); const c = yt.installed ?? yt.web
  const [ttClave, ttSecreto] = leerLocal('tiktok_app.txt').split(/\r?\n/).map((s) => s.trim())
  return {
    IG_TOKEN: leerLocal('instagram_token.txt'), IG_USER_ID: leerLocal('instagram_id.txt'),
    YT_CLIENT_ID: c.client_id, YT_CLIENT_SECRET: c.client_secret,
    YT_REFRESH_TOKEN: JSON.parse(leerLocal('youtube_token.json')).refresh_token,
    TT_CLIENT_KEY: ttClave, TT_CLIENT_SECRET: ttSecreto,
  }
}
const K = claves()

async function json(url, opciones) {
  const r = await fetch(url, opciones)
  const d = await r.json().catch(() => ({}))
  if (!r.ok || d.error?.message || (d.error?.code && d.error.code !== 'ok')) {
    throw new Error(`${new URL(url).host}${new URL(url).pathname}: ${d.error?.message || d.error?.code || d.error || r.status}`)
  }
  return d
}

// Título corto: la primera oración del texto del post, sin hashtags, hasta 70 letras.
function titulo(t) {
  const linea = (t ?? '').split('\n').map((s) => s.replace(/\s*#\S+/g, '').trim()).find(Boolean) ?? ''
  const oracion = (linea.match(/^.+?[.?!:](?=\s|$)/)?.[0] ?? linea).replace(/:$/, '')
  return oracion.length > 70 ? oracion.slice(0, 69).replace(/\s+\S*$/, '') + '…' : oracion
}
// Clave para juntar el mismo reel en las dos redes: el comienzo del texto, sin acentos ni signos.
const clave = (t) => (t ?? '').normalize('NFD').replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 60)

// ---------- Instagram: seguidores y los últimos reels ----------
async function instagram() {
  const ig = (ruta, p = {}) => json(`https://graph.facebook.com/v25.0/${ruta}?${new URLSearchParams({ ...p, access_token: K.IG_TOKEN })}`)
  const cuenta = await ig(K.IG_USER_ID, { fields: 'followers_count' })
  const { data = [] } = await ig(`${K.IG_USER_ID}/media`, { fields: 'id,caption,media_product_type,permalink,timestamp', limit: '15' })
  const reels = data.filter((m) => m.media_product_type === 'REELS').slice(0, 8)
  const videos = await Promise.all(reels.map(async (m) => {
    const { data: met = [] } = await ig(`${m.id}/insights`, { metric: 'views' })
    return { texto: m.caption, hora: Date.parse(m.timestamp), url: m.permalink, vistas: met[0]?.values?.[0]?.value ?? met[0]?.total_value?.value ?? 0 }
  }))
  return { seguidores: cuenta.followers_count, videos }
}

// ---------- YouTube: suscriptores y títulos de los últimos videos ----------
async function youtube() {
  const t = await json('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: K.YT_CLIENT_ID, client_secret: K.YT_CLIENT_SECRET, refresh_token: K.YT_REFRESH_TOKEN, grant_type: 'refresh_token' }),
  })
  const yt = (recurso, p) => json(`https://www.googleapis.com/youtube/v3/${recurso}?${new URLSearchParams(p)}`, { headers: { Authorization: `Bearer ${t.access_token}` } })
  const { items: [canal] } = await yt('channels', { part: 'statistics,contentDetails', mine: 'true' })
  // Solo para el nombre corto de cada reel: el título de YouTube empieza con la pregunta ("¿De qué vive Chubut?").
  const { items = [] } = await yt('playlistItems', { part: 'snippet,contentDetails', playlistId: canal.contentDetails.relatedPlaylists.uploads, maxResults: '10' })
  const titulos = items.map((i) => ({ titulo: i.snippet.title, hora: Date.parse(i.contentDetails.videoPublishedAt ?? i.snippet.publishedAt) }))
  return { seguidores: Number(canal.statistics.subscriberCount), titulos }
}

// ---------- TikTok (el permiso dura 24 h y se renueva; el de renovación puede cambiar y se guarda cifrado) ----------
function cifrado() {
  const llave = Buffer.from(LOCAL ? leerLocal('widget_tiktok_clave.txt') : K.TT_TOKEN_KEY, 'base64')
  return {
    leer() {
      const b = Buffer.from(fs.readFileSync(TOKEN_TT, 'utf8').trim(), 'base64')
      const d = crypto.createDecipheriv('aes-256-gcm', llave, b.subarray(0, 12))
      d.setAuthTag(b.subarray(12, 28))
      return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'))
    },
    guardar(obj) {
      const iv = crypto.randomBytes(12)
      const c = crypto.createCipheriv('aes-256-gcm', llave, iv)
      const cuerpo = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()])
      fs.writeFileSync(TOKEN_TT, Buffer.concat([iv, c.getAuthTag(), cuerpo]).toString('base64') + '\n')
    },
  }
}

async function tiktok() {
  const caja = cifrado()
  let t = caja.leer()
  if (!(t.vence > Date.now() + 60_000)) {
    if (t.refresh_vence < Date.now()) throw new Error('El permiso de TikTok venció: hay que volver a autorizar en la PC y correr --preparar.')
    const n = await json('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_key: K.TT_CLIENT_KEY, client_secret: K.TT_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: t.refresh_token }),
    })
    t = { access_token: n.access_token, vence: Date.now() + n.expires_in * 1000, refresh_token: n.refresh_token, refresh_vence: Date.now() + n.refresh_expires_in * 1000 }
    caja.guardar(t)
  }
  const tt = (ruta, campos, cuerpo) => json(`https://open.tiktokapis.com/v2/${ruta}?fields=${campos}`, {
    method: cuerpo ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${t.access_token}`, ...(cuerpo && { 'Content-Type': 'application/json' }) },
    body: cuerpo && JSON.stringify(cuerpo),
  })
  const { data: { user } } = await tt('user/info/', 'follower_count')
  const { data } = await tt('video/list/', 'id,title,share_url,view_count,create_time', { max_count: 10 })
  const videos = (data.videos ?? []).map((v) => ({ texto: v.title, hora: v.create_time * 1000, url: v.share_url?.split('?')[0], vistas: v.view_count ?? 0 }))
  return { seguidores: user.follower_count, videos }
}

// ---------- armado ----------
function isoAR(ms = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}-03:00`
}

// Nombre corto: la pregunta del título de YouTube ("¿De qué vive Chubut?"), o el título entero si no hay pregunta.
// Si la pregunta es larga, se corta en su primera parte: "¿Cuántos aeropuertos tiene Argentina y cuál…?" → "¿Cuántos aeropuertos tiene Argentina?".
function nombreCorto(t) {
  let corto = t.match(/^¿[^?]+\?/)?.[0] ?? t.split(/[:|]/)[0].trim()
  if (corto.length > 40) {
    const corte = Math.max(...[' y ', ', ', ' o '].map((sep) => corto.lastIndexOf(sep, 40)))
    if (corte > 15) corto = corto.slice(0, corte) + (corto.startsWith('¿') ? '?' : '')
  }
  return corto
}

/** Junta cada reel de Instagram con su par de TikTok y devuelve los 3 más nuevos. */
function ultimosReels(ig, tt, yt) {
  const libres = [...(tt?.videos ?? [])]
  const reels = (ig?.videos ?? []).map((v) => {
    let i = libres.findIndex((x) => clave(x.texto) && clave(x.texto) === clave(v.texto))
    if (i < 0) i = libres.findIndex((x) => Math.abs(x.hora - v.hora) < 3 * 3600e3)
    const par = i >= 0 ? libres.splice(i, 1)[0] : null
    return { texto: v.texto, hora: Math.max(v.hora, par?.hora ?? 0), instagram: v, tiktok: par }
  })
  for (const v of libres) reels.push({ texto: v.texto, hora: v.hora, instagram: null, tiktok: v })
  const red = (x) => (x ? { views: x.vistas, url: x.url } : null)
  return reels.sort((a, b) => b.hora - a.hora).slice(0, 3)
    .map((r) => {
      const deYoutube = yt?.titulos.find((x) => Math.abs(x.hora - r.hora) < 3 * 3600e3)
      return { ...r, nombre: deYoutube ? nombreCorto(deYoutube.titulo) : titulo(r.texto) }
    })
    .map((r) => ({ title: r.nombre || 'Reel de DATERO', published_at: isoAR(r.hora), instagram: red(r.instagram), tiktok: red(r.tiktok) }))
}

async function armar() {
  const anterior = fs.existsSync(SALIDA) ? JSON.parse(fs.readFileSync(SALIDA, 'utf8')) : null
  const errores = []
  const leer = async (nombre, fn) => { try { return await fn() } catch (e) { errores.push(`${nombre}: ${e.message}`); return null } }
  const [ig, yt, tt] = await Promise.all([leer('Instagram', instagram), leer('YouTube', youtube), leer('TikTok', tiktok)])
  if (!ig && !yt && !tt) throw new Error(`No respondió ninguna red.\n${errores.join('\n')}`)

  // Si una red falla, se deja su último valor publicado.
  const previo = (id) => anterior?.followers?.find((k) => k.id === id)?.value ?? null
  const salida = {
    updated_at: isoAR(),
    followers: [
      { id: 'instagram', label: 'Instagram', value: ig?.seguidores ?? previo('instagram'), unit: 'seguidores' },
      { id: 'tiktok', label: 'TikTok', value: tt?.seguidores ?? previo('tiktok'), unit: 'seguidores' },
      { id: 'youtube', label: 'YouTube', value: yt?.seguidores ?? previo('youtube'), unit: 'suscriptores' },
    ],
    latest_videos: ig || tt ? ultimosReels(ig, tt, yt) : anterior?.latest_videos ?? [],
  }
  fs.mkdirSync(path.dirname(SALIDA), { recursive: true })
  fs.writeFileSync(SALIDA, JSON.stringify(salida, null, 1) + '\n')
  console.log(`widget.json: ${(fs.statSync(SALIDA).size / 1024).toFixed(1)} KB`)
  // Una red caída no frena la publicación: queda como aviso en GitHub Actions.
  for (const e of errores) console.log(`::warning::Red sin leer (se usó el último valor) · ${e}`)
}

// ---------- preparación (solo en la PC) ----------
function preparar() {
  const archivoClave = path.join(CREDENCIALES, 'widget_tiktok_clave.txt')
  if (!fs.existsSync(archivoClave)) fs.writeFileSync(archivoClave, crypto.randomBytes(32).toString('base64'))
  const t = JSON.parse(leerLocal('tiktok_token.json'))
  fs.mkdirSync(path.dirname(TOKEN_TT), { recursive: true })
  cifrado().guardar({ access_token: t.access_token, vence: t.vence, refresh_token: t.refresh_token, refresh_vence: t.refresh_vence })
  const c = claves()
  const lineas = ['IG_TOKEN', 'IG_USER_ID', 'YT_CLIENT_ID', 'YT_CLIENT_SECRET', 'YT_REFRESH_TOKEN', 'TT_CLIENT_KEY', 'TT_CLIENT_SECRET']
    .map((n) => `${n}\n${c[n]}\n`).concat(`TT_TOKEN_KEY\n${leerLocal('widget_tiktok_clave.txt')}\n`)
  fs.writeFileSync(path.join(CREDENCIALES, 'SECRETS_GITHUB.txt'),
    'Secrets del repo del widget (Settings > Secrets and variables > Actions > New repository secret).\n' +
    'Cada bloque: primero el nombre, abajo el valor. BORRAR ESTE ARCHIVO cuando estén cargados.\n\n' + lineas.join('\n'))
  console.log('Listo: datos/tiktok_token.enc cifrado y .credenciales/SECRETS_GITHUB.txt escrito (8 secrets). No se imprimió ningún valor.')
}

if (process.argv.includes('--preparar')) preparar()
else await armar().catch((e) => { console.error(e.message); process.exitCode = 1 })

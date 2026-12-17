// Arma public/widget.json con los indicadores de DATERO para el widget del celular.
//
//   node armar.mjs             en GitHub Actions: las claves vienen de los secrets (variables de entorno)
//   node armar.mjs --local     en la PC: las claves salen de "Departamento de video/.credenciales"
//   node armar.mjs --preparar  en la PC, una sola vez: cifra el permiso de TikTok en datos/tiktok_token.enc y
//                              escribe en .credenciales/SECRETS_GITHUB.txt lo que hay que pegar en el repo
//
// Lee Instagram, YouTube y TikTok por API, sin depender de la PC: la lista de reels sale de cada red.
// Guarda una foto diaria de los totales en datos/historial.json (de ahí salen los cambios semanales y la serie).
// El archivo publicado solo tiene cifras agregadas, títulos y links públicos: ninguna clave ni dato personal.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const CREDENCIALES = path.join(AQUI, '..', 'Departamento de video', '.credenciales')
const HISTORIAL = path.join(AQUI, 'datos', 'historial.json')
const TOKEN_TT = path.join(AQUI, 'datos', 'tiktok_token.enc')
const SALIDA = path.join(AQUI, 'public', 'widget.json')
const ZONA = 'America/Argentina/Buenos_Aires'
const TABLERO = 'https://claude.ai/artifact/8J5QbmobiqzVWgxPzZwX2S'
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
function primeraLinea(t) {
  const linea = (t ?? '').split('\n').map((s) => s.replace(/\s*#\S+/g, '').trim()).find(Boolean) ?? ''
  const oracion = linea.match(/^.+?[.?!:](?=\s|$)/)?.[0] ?? linea
  return oracion.length > 70 ? oracion.slice(0, 69).replace(/\s+\S*$/, '') + '…' : oracion
}

// ---------- Instagram ----------
async function instagram() {
  const ig = (ruta, p = {}) => json(`https://graph.facebook.com/v25.0/${ruta}?${new URLSearchParams({ ...p, access_token: K.IG_TOKEN })}`)
  const cuenta = await ig(K.IG_USER_ID, { fields: 'followers_count' })
  const posts = []
  let pagina = await ig(`${K.IG_USER_ID}/media`, { fields: 'id,caption,media_product_type,permalink', limit: '50' })
  while (pagina) {
    posts.push(...(pagina.data ?? []).filter((m) => m.media_product_type === 'REELS'))
    pagina = pagina.paging?.next ? await json(pagina.paging.next) : null
  }
  const videos = await Promise.all(posts.map(async (m) => {
    const { data = [] } = await ig(`${m.id}/insights`, { metric: 'views' })
    return { red: 'instagram', titulo: primeraLinea(m.caption), url: m.permalink, vistas: data[0]?.values?.[0]?.value ?? data[0]?.total_value?.value ?? 0 }
  }))
  return { seguidores: cuenta.followers_count, videos }
}

// ---------- YouTube ----------
async function youtube() {
  const t = await json('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: K.YT_CLIENT_ID, client_secret: K.YT_CLIENT_SECRET, refresh_token: K.YT_REFRESH_TOKEN, grant_type: 'refresh_token' }),
  })
  const yt = (recurso, p) => json(`https://www.googleapis.com/youtube/v3/${recurso}?${new URLSearchParams(p)}`, { headers: { Authorization: `Bearer ${t.access_token}` } })
  const { items: [canal] } = await yt('channels', { part: 'statistics,contentDetails', mine: 'true' })
  const ids = []
  let token = ''
  do {
    const p = await yt('playlistItems', { part: 'contentDetails', playlistId: canal.contentDetails.relatedPlaylists.uploads, maxResults: '50', ...(token && { pageToken: token }) })
    ids.push(...p.items.map((i) => i.contentDetails.videoId))
    token = p.nextPageToken ?? ''
  } while (token)
  const videos = []
  for (let i = 0; i < ids.length; i += 50) {
    const { items } = await yt('videos', { part: 'snippet,statistics', id: ids.slice(i, i + 50).join(',') })
    for (const v of items) videos.push({ red: 'youtube', titulo: primeraLinea(v.snippet.title), url: `https://www.youtube.com/shorts/${v.id}`, vistas: Number(v.statistics.viewCount ?? 0) })
  }
  return { seguidores: Number(canal.statistics.subscriberCount), videos }
}

// ---------- TikTok (el permiso dura 24 h y se renueva; el de renovación puede cambiar y se guarda cifrado) ----------
function cifrado() {
  const clave = Buffer.from(LOCAL ? leerLocal('widget_tiktok_clave.txt') : K.TT_TOKEN_KEY, 'base64')
  return {
    leer() {
      const b = Buffer.from(fs.readFileSync(TOKEN_TT, 'utf8').trim(), 'base64')
      const d = crypto.createDecipheriv('aes-256-gcm', clave, b.subarray(0, 12))
      d.setAuthTag(b.subarray(12, 28))
      return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'))
    },
    guardar(obj) {
      const iv = crypto.randomBytes(12)
      const c = crypto.createCipheriv('aes-256-gcm', clave, iv)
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
  const videos = []
  let cursor
  for (let vuelta = 0; vuelta < 25; vuelta++) {
    const { data } = await tt('video/list/', 'id,title,share_url,view_count', { max_count: 20, ...(cursor && { cursor }) })
    for (const v of data.videos ?? []) videos.push({ red: 'tiktok', titulo: primeraLinea(v.title), url: v.share_url?.split('?')[0], vistas: v.view_count ?? 0 })
    if (!data.has_more) break
    cursor = data.cursor
  }
  return { seguidores: user.follower_count, videos }
}

// ---------- armado ----------
const hoyAR = (ms = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(ms)
function isoAR(ms = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}-03:00`
}
const diaMenos = (dia, n) => new Date(Date.parse(dia + 'T12:00:00Z') - n * 864e5).toISOString().slice(0, 10)

async function armar() {
  const anterior = fs.existsSync(SALIDA) ? JSON.parse(fs.readFileSync(SALIDA, 'utf8')) : null
  const historial = fs.existsSync(HISTORIAL) ? JSON.parse(fs.readFileSync(HISTORIAL, 'utf8')) : {}
  const ultimo = historial[Object.keys(historial).sort().at(-1)] ?? null
  const errores = []
  const leer = async (nombre, fn) => { try { return await fn() } catch (e) { errores.push(`${nombre}: ${e.message}`); return null } }
  const [ig, yt, tt] = await Promise.all([leer('Instagram', instagram), leer('YouTube', youtube), leer('TikTok', tiktok)])
  if (!ig && !yt && !tt) throw new Error(`No respondió ninguna red.\n${errores.join('\n')}`)

  // Si una red falla, se usa su último valor guardado para no mostrar una caída falsa.
  const suma = (r) => r?.videos.reduce((s, v) => s + v.vistas, 0)
  const foto = {
    vistas_ig: suma(ig) ?? ultimo?.vistas_ig ?? 0, vistas_yt: suma(yt) ?? ultimo?.vistas_yt ?? 0, vistas_tt: suma(tt) ?? ultimo?.vistas_tt ?? 0,
    seguidores_ig: ig?.seguidores ?? ultimo?.seguidores_ig ?? null, suscriptores_yt: yt?.seguidores ?? ultimo?.suscriptores_yt ?? null,
    seguidores_tt: tt?.seguidores ?? ultimo?.seguidores_tt ?? null,
  }
  foto.vistas_totales = foto.vistas_ig + foto.vistas_yt + foto.vistas_tt
  const hoy = hoyAR()
  historial[hoy] = foto
  for (const dia of Object.keys(historial)) if (dia < diaMenos(hoy, 120)) delete historial[dia]
  fs.mkdirSync(path.dirname(HISTORIAL), { recursive: true })
  fs.writeFileSync(HISTORIAL, JSON.stringify(historial, null, 1) + '\n')

  const hace = (n, campo) => historial[diaMenos(hoy, n)]?.[campo] ?? null
  const dif = (a, b) => (a == null || b == null ? null : a - b)
  const v7 = dif(foto.vistas_totales, hace(7, 'vistas_totales'))
  const v7antes = dif(hace(7, 'vistas_totales'), hace(14, 'vistas_totales'))
  const kpi = (id, label, value, delta, unit = 'personas') => ({ id, label, value, unit, delta, delta_period: 'vs. semana anterior' })

  const dias = Object.keys(historial).sort()
  const puntos = dias.slice(1).filter((d) => historial[diaMenos(d, 1)])
    .map((d) => ({ x: d, y: historial[d].vistas_totales - historial[diaMenos(d, 1)].vistas_totales })).slice(-30)

  const top = [ig, yt, tt].flatMap((r) => r?.videos ?? []).filter((v) => v.url?.startsWith('https://'))
  const topFinal = top.length ? top.sort((a, b) => b.vistas - a.vistas).slice(0, 10)
    .map((v) => ({ title: v.titulo || 'Reel de DATERO', value: v.vistas, url: v.url, red: v.red })) : anterior?.top ?? []

  const salida = {
    updated_at: isoAR(),
    kpis: [
      kpi('vistas_totales', 'Vistas totales', foto.vistas_totales, dif(foto.vistas_totales, hace(7, 'vistas_totales')), 'vistas'),
      kpi('vistas_7d', 'Vistas 7 días', v7, dif(v7, v7antes), 'vistas'),
      kpi('seguidores_ig', 'Seguidores IG', foto.seguidores_ig, dif(foto.seguidores_ig, hace(7, 'seguidores_ig'))),
      kpi('seguidores_tt', 'Seguidores TikTok', foto.seguidores_tt, dif(foto.seguidores_tt, hace(7, 'seguidores_tt'))),
      kpi('suscriptores_yt', 'Suscriptores YT', foto.suscriptores_yt, dif(foto.suscriptores_yt, hace(7, 'suscriptores_yt'))),
    ],
    series: { label: 'Vistas por día', points: puntos },
    top: topFinal,
    vistas_por_red: { instagram: foto.vistas_ig, tiktok: foto.vistas_tt, youtube: foto.vistas_yt },
    redes_sin_leer: errores.map((e) => e.split(':')[0]),
    dashboard_url: TABLERO,
  }
  fs.mkdirSync(path.dirname(SALIDA), { recursive: true })
  fs.writeFileSync(SALIDA, JSON.stringify(salida, null, 1) + '\n')
  const kb = (fs.statSync(SALIDA).size / 1024).toFixed(1)
  console.log(`widget.json: ${kb} KB · vistas ${foto.vistas_totales} · reels IG ${ig?.videos.length ?? '-'} · YT ${yt?.videos.length ?? '-'} · TT ${tt?.videos.length ?? '-'}`)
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

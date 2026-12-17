# Widget de DATERO

GitHub Actions corre `armar.mjs` cada 2 horas: lee por API los seguidores de Instagram, TikTok y YouTube y las vistas
en Instagram y TikTok de los últimos 3 reels, y publica `public/widget.json` en GitHub Pages. No depende de ninguna PC.

- Las claves están en los secrets del repo, nunca en el código.
- `datos/tiktok_token.enc` es el permiso de TikTok cifrado (AES-256-GCM, clave en el secret `TT_TOKEN_KEY`):
  se renueva solo y se vuelve a guardar en cada corrida.
- Si una red falla, se usa su último valor y queda un aviso en la corrida (pestaña Actions).
- Si el permiso de TikTok vence o se rompe: en la PC, `node tiktok.mjs autorizar`, después
  `node armar.mjs --preparar`, subir `datos/tiktok_token.enc` y actualizar el secret `TT_TOKEN_KEY` si cambió.

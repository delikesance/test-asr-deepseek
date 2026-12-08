# DeepSeek ASR — Speech-to-Text Web App

Application web TypeScript (React + Vite + proxy Node.js Hono) utilisant l'API officielle **DeepSeek ASR** (`POST https://api.deepseek.com/v1/tools/asr`).

## Fonctionnement

- **Capture navigateur** : capture audio via `AudioWorklet`, rééchantillonnage et encodage **WAV PCM 16-bit mono 16 kHz** directement côté client.
- **Proxy sécurisé** : le serveur Node.js/Hono expose `POST /api/asr` et transmet le fichier à DeepSeek avec `DEEPSEEK_API_KEY` lue depuis `.env` (jamais exposée au navigateur).
- **Limites API DeepSeek** : durée max **120 s**, taille max **8 Mio**, détection automatique parmi **21 langues** (sans streaming).

## Configuration

1. Copiez `.env.example` vers `.env` et renseignez votre clé :
   ```env
   DEEPSEEK_API_KEY=sk-...
   PORT=3001
   ```
2. Installez les dépendances :
   ```bash
   npm install
   ```

## Commandes

- **Développement** (API `:3001` + frontend Vite `:5173`) :
  ```bash
  npm run dev
  ```
- **Vérification TypeScript** :
  ```bash
  npm run typecheck
  ```
- **Tests unitaires et d'intégration** :
  ```bash
  npm run test
  ```
- **Build & démarrage production** :
  ```bash
  npm run build
  npm start
  ```

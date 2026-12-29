<div align="center">
 <a href="https://ytify.netlify.app"><img src="public/old-assets/ytify_thumbnail_max.webp" width="70%"></a>

[![Netlify Status](https://api.netlify.com/api/v1/badges/fbbcc532-3ef6-41fc-b61e-26cb17cfb6ba/deploy-status)](https://app.netlify.com/sites/ytify/deploys)
[![Telegram Online](https://img.shields.io/endpoint?style=flat&url=https%3A%2F%2Ftg.sumanjay.workers.dev%2Fytifytg)](https://t.me/ytifytg)

</div>

_**Experience audio streaming on intention, not attention seeking algorithms or behaviour hacking practices.**_

[**ytify**](https://ytify.pp.ua) is designed to be a lean, modern, and intentional tool. By taking a pragmatic approach to design and resource use, we provide an ethical listening experience that puts you in control, free from the information overload of typical online media applications.

The journey began with a frustration. As a regular user of NewPipe in 2021, I relied on it for background audio, but noticed its failure to stream under poor network conditions. This led to a simple support issue which, when left unresolved, became the seed for a solution. Taking the problem into my own hands, I started the ytify project in January 2022 to build an application that prioritized robust performance and efficient use of resources from the ground up.

## Features ✨

- Slow Internet Speed Playback
- Queue Management with Author Grouping
- Collection Sharing through shareable links
- OPFS audio caching support for offline use
- Optional **Navidrome / OpenSubsonic** plugin (lazy-loaded) with format/codec filtering (`OPUS`, `FLAC`, `MP3`, `AAC`, `WAV`, `OGG`, `Hi-Res`), embedded synced lyrics, scrobbling, and unified queue playback
- Sponsor Block support for when listening to videos
- Dynamic Theming taken from album art
- Cloud Sync across devices
- ListenBrainz Music Recommendations for Songs in Queue
- Support for saving progress on long audio listening sessions

<img width="2526" height="1600" alt="image" src="https://github.com/user-attachments/assets/7e101587-c1f3-49c9-badc-b201f552ec03" />

<img width="3000" height="3600" alt="1000067919" src="https://github.com/user-attachments/assets/14ec1a13-3e04-4ca4-a005-eb33f53cdb67" />

<img width="2526" height="1600" alt="image" src="https://github.com/user-attachments/assets/6cfee9bb-879c-4d96-8135-c65e8cfe9ffb" />

## YouTube Terms & Copyright ℹ️

ytify is an independent, unofficial client that is not affiliated with or endorsed by YouTube. All content, branding, and trademarks are the property of their respective owners; use of YouTube's services and audio streams is subject to the [YouTube Terms of Service](https://www.youtube.com/t/terms) and applicable copyright and intellectual property agreements.

## Privacy

ytify is open source and designed to stay lean and local-first. Here is the exact data handled by our hosted services and why:

- **Service abuse protection**: If an IP abuses hosted endpoints, it is logged temporarily to enforce a block and removed once the abuse window expires.
- **CloudSync (opt-in)**: When enabled, your library data (playlists, collections, preferences — no personal identity data) is stored on our server and automatically removed after 1 month of inactivity.
- **Community Listening (opt-out)**: To reduce redundant Invidious requests and power the Community Listening feed, ytify shares minimal public stream extraction data (video ID, title, author, duration, proxy origin, compressed audio and video stream URL stubs, and URL-derived expiry timestamp) when playback succeeds via built-in Invidious instances. You can opt out at any time from **Settings**. No listening history, playlists, Navidrome tracks, local files, or custom Invidious instance URLs are ever sent.
  - **Custom instances**: When a custom Invidious instance is configured in **Settings**, playback uses only that instance — Community lookup, submissions, and hosted fallback are bypassed so private instances stay private.
  - **Retention**: Shared extractions are automatically pruned as soon as their stream URL expires (typically within 6 hours).
  - **Fallback credit scorecard**: Each client generates an anonymous local contributor token (no account or IP tracking required). Submissions earn **ytify fallback streaming credits** stored against a hashed token and redeemed (`-1` per successful call) on hosted fallback streams; no personal info is attached.

## Donations

- **FIAT / UPI** `animesh.5383@waicici`

- **Monero / XMR** `87BtajHDsoGD5acvkKgi2j385ZKUbJkH4QBoCQtFGgTARKWRAVEo28RLs1S3P3w6AgMkjcNLmSST7CLuxKFuzXciJiNBQqH`

## Translations 🗺️

[![Translation status](https://hosted.weblate.org/widget/ytify/multi-auto.svg)](https://hosted.weblate.org/engage/ytify/)
ytify is being translated into multiple languages using [Weblate](https://hosted.weblate.org/projects/ytify/web).

## Acknowledgements 🙏

- [InnerTube API](https://github.com/LuanRT/YouTube.js) - Powers the ytify backend.
- [Solid.js](https://www.solidjs.com/) - Performant UI Library
- [LRCLIB](https://lrclib.net) - Synced Lyrics Provider
- [Netlify](https://www.netlify.com) - Hosting, PR Previews, Edge Functions
- [Cloudflare](https://www.cloudflare.com) - Workers, Durable Objects & SQLite powering CloudSync
- [Bun](https://bun.sh) - Package Manager, Test Runner & Build Orchestration
- [Vite](https://vitejs.dev) - Development Server, Code Bundling, Project Scaffolding
- [Remix Icons](https://github.com/Remix-Design/RemixIcon) - Special Thanks to Remix Icons for being with us through the years

# AngelAgent — Web Frontend (PWA)

The AngelAgent app frontend lives **here, inside AngelAgent**. The app is
live at [unitedbeats.net](https://unitedbeats.net): an agentic workspace —
streaming chat console with sessions and side chats, file/image
attachments, an approvals queue, automations, memory & agents, and
per-tenant branding loaded from `/api/tenant`. **AngelAgent** is the
technology/repo name; **United Core** is the business name for the service
built on it.

Built: a dependency-free static PWA (installable, service worker,
manifest) in vanilla JS/HTML/CSS. Obsidian Prism is the default skin
(prism-dark and classic alternatives ship alongside); scroll physics live
in `frontend/scroll_physics.js`. Phone form factor is this same PWA.

Run it via the backend (`../backend/`): `npm --prefix ../backend start`,
then open http://localhost:4173.

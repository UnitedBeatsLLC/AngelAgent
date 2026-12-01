# AngelAgent — Web Frontend (PWA)

The AngelAgent app frontend lives **here, inside AngelAgent** — not in ShiftBeat. AngelAgent is the product (whitelabel agentic platform); ShiftBeat (the parent repo) is the service business that installs and operates it for clients, and HyperNexus (`../HyperNexus/`) is the governance engine underneath.

**Built (v0.1.0):** static PWA (installable, service worker, manifest) — chat + side chats, task board, approvals queue, per-tenant branding (name/logo/color) loaded from `/api/tenant`. Employee front door only: the owner's console is aicrm (`docs/BRANDED_APP_DISCUSSION.md` layer 2). Phone form factor is this same PWA (PWA-first per the discussion doc; native wrappers only under a client's own store account, Apple 4.3).

Run it via the backend (`../backend/`): `npm --prefix ../backend start`, then open http://localhost:4173.

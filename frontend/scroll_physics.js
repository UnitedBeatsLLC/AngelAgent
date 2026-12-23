// AngelAgent message-list interaction layer — Dec 23, 2026 directive
// ("make it the slickest one"): physics scrolling as the client default.
//
//   1. PHYSICS SCROLLING: wheel input feeds a momentum integrator — the list
//      glides and decelerates to a stop; at the bounds the leftover velocity
//      becomes a rubber-band overshoot (spring back with a few visible
//      oscillations, then settle).
//   2. PGUP/PGDN AS KICKS: each press adds a velocity impulse (~a paragraph
//      of content); repeated presses stack momentum. Works while the
//      composer is focused; focus is never stolen.
//   3. FOLLOW DISCIPLINE: new content glides into view ONLY when the list is
//      already at (or gliding to) the bottom. Any user scroll input — wheel,
//      keys, touch, scrollbar — disarms follow instantly. No autojump, ever.
//   4. EASING VARIANTS: spring (default) / expo / jello, switchable in the
//      console's mode row, persisted in localStorage "aa.scrollEasing".
//
// All listeners are DELEGATED at document level and the list element is
// resolved fresh per event: app.js may replace the #messages node when it
// re-renders, and this layer must keep working on the node that's live.
//
// app.js hooks: window.aaFollow(el) replaces unconditional
// `el.scrollTop = 1e9` on streaming/send paths; window.aaBottom(el) is the
// deliberate jump (session open). Call sites keep the old assignment as a
// fallback if this file failed to load.
(function () {
	"use strict";

	var STORE_KEY = "aa.scrollEasing";
	var EASINGS = ["spring", "expo", "jello"];
	var reduced = false;
	try {
		reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	} catch (e) {
		/* no matchMedia — proceed */
	}

	function easingName() {
		try {
			var v = localStorage.getItem(STORE_KEY);
			return EASINGS.indexOf(v) >= 0 ? v : "spring";
		} catch (e) {
			return "spring";
		}
	}
	function setEasing(name) {
		if (EASINGS.indexOf(name) < 0) return;
		try {
			localStorage.setItem(STORE_KEY, name);
		} catch (e) {
			/* private mode — session-only */
		}
		controllers.forEach(function (c) {
			c.easing = name;
		});
		var sel = document.getElementById("scrollEasingSel");
		if (sel && sel.value !== name) sel.value = name;
	}

	function easeOutExpo(t) {
		return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
	}
	function easeOutBack(t) {
		var c = 2.2;
		return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
	}

	var controllers = [];

	function Controller(el) {
		this.el = el;
		this.easing = easingName();
		this.v = 0; // wheel/kick momentum, px per 16.7ms frame
		this.raf = 0;
		this.lastTs = 0;
		this.glide = null; // programmatic move (follow)
		this.over = 0; // rubber-band overshoot px (rendered as transform)
		this.overV = 0;
		this.armed = this.atBottom(); // follow armed only if actually at bottom
		this.selfScroll = false;
		controllers.push(this);
	}

	Controller.prototype.maxTop = function () {
		return Math.max(0, this.el.scrollHeight - this.el.clientHeight);
	};
	Controller.prototype.atBottom = function () {
		return this.maxTop() - this.el.scrollTop <= 48;
	};
	Controller.prototype.setTop = function (y) {
		this.selfScroll = true;
		this.el.scrollTop = y;
		this.selfScroll = false;
	};

	Controller.prototype.kick = function (dir) {
		this.armed = false;
		this.glide = null;
		if (reduced) {
			this.setTop(this.el.scrollTop + dir * Math.max(140, this.el.clientHeight * 0.36));
			this.armed = this.atBottom();
			return;
		}
		var impulse = Math.max(140, this.el.clientHeight * 0.36) * 0.42;
		this.v += dir * impulse;
		if (this.v > 130) this.v = 130;
		if (this.v < -130) this.v = -130;
		this.start();
	};

	Controller.prototype.start = function () {
		if (this.raf) return;
		var self = this;
		this.lastTs = 0;
		this.raf = requestAnimationFrame(function (ts) {
			self.tick(ts);
		});
	};

	Controller.prototype.tick = function (ts) {
		this.raf = 0;
		if (!this.lastTs) this.lastTs = ts;
		var dtN = Math.min(3, Math.max(0.2, (ts - this.lastTs) / 16.7));
		this.lastTs = ts;
		var el = this.el;
		var max = this.maxTop();
		var busy = false;

		if (this.glide) {
			var g = this.glide;
			if (g.mode === "spring") {
				var target = g.target();
				var pos = el.scrollTop;
				g.vel += (target - pos) * 0.16 * dtN;
				g.vel *= Math.pow(0.72, dtN);
				pos += g.vel * dtN;
				if (Math.abs(target - pos) < 0.8 && Math.abs(g.vel) < 0.8) {
					this.setTop(target);
					this.glide = null;
					this.armed = this.atBottom();
				} else {
					this.setTop(Math.max(0, Math.min(this.maxTop(), pos)));
					busy = true;
				}
			} else {
				g.t += (ts - g.startTs) / g.dur;
				var targetNow = g.target();
				if (g.t >= 1) {
					this.setTop(targetNow);
					this.glide = null;
					this.armed = this.atBottom();
				} else {
					this.setTop(g.from + (targetNow - g.from) * g.ease(g.t));
					busy = true;
				}
			}
		}

		if (this.v !== 0) {
			var next = el.scrollTop + this.v * dtN;
			this.v *= Math.pow(0.94, dtN);
			if (Math.abs(this.v) < 0.35) this.v = 0;
			if (next < 0) {
				this.overV += this.v * 0.9;
				this.setTop(0);
				this.v = 0;
			} else if (next > max) {
				this.overV += this.v * 0.9;
				this.setTop(max);
				this.v = 0;
			} else {
				this.setTop(next);
			}
			if (this.v !== 0) busy = true;
			if (this.v === 0) this.armed = this.atBottom();
		}

		if (this.over !== 0 || this.overV !== 0) {
			this.overV += -this.over * 0.16 * dtN;
			this.overV *= Math.pow(0.7, dtN);
			this.over += this.overV * dtN;
			if (this.over > 90) this.over = 90;
			if (this.over < -90) this.over = -90;
			if (Math.abs(this.over) < 0.4 && Math.abs(this.overV) < 0.4) {
				this.over = 0;
				this.overV = 0;
				el.style.transform = "";
			} else {
				var atMax = el.scrollTop >= this.maxTop() - 1;
				var sign = atMax ? -1 : 1;
				el.style.transform = "translateY(" + (sign * this.over).toFixed(1) + "px)";
				busy = true;
			}
		}

		if (busy) this.start();
	};

	Controller.prototype.glideToBottom = function () {
		var self = this;
		this.v = 0;
		if (reduced) {
			this.setTop(this.maxTop());
			this.armed = true;
			return;
		}
		if (this.easing === "spring") {
			this.glide = {
				mode: "spring",
				vel: this.glide && this.glide.mode === "spring" ? this.glide.vel : 0,
				target: function () {
					return self.maxTop();
				},
			};
		} else {
			this.glide = {
				mode: "tween",
				from: this.el.scrollTop,
				startTs: performance.now(),
				t: 0,
				dur: this.easing === "jello" ? 620 : 400,
				ease: this.easing === "jello" ? easeOutBack : easeOutExpo,
				target: function () {
					return self.maxTop();
				},
			};
		}
		this.start();
	};

	Controller.prototype.follow = function () {
		if (this.armed || this.atBottom()) {
			this.armed = true;
			this.glideToBottom();
		}
	};

	Controller.prototype.toBottom = function () {
		this.glide = null;
		this.v = 0;
		this.over = 0;
		this.overV = 0;
		this.el.style.transform = "";
		this.setTop(this.maxTop());
		this.armed = true;
	};

	function controllerFor(el) {
		if (!el) return null;
		for (var i = 0; i < controllers.length; i++) if (controllers[i].el === el) return controllers[i];
		return new Controller(el);
	}
	function listEl() {
		return document.getElementById("messages");
	}
	function scrollerFromEvent(e) {
		var t = e.target;
		if (!t || !t.closest) return null;
		var el = t.closest("#messages");
		return el ? controllerFor(el) : null;
	}

	// ---- delegated listeners (survive #messages node replacement) ----
	document.addEventListener(
		"wheel",
		function (e) {
			if (e.ctrlKey || reduced) return;
			var c = scrollerFromEvent(e);
			if (!c) return;
			e.preventDefault();
			c.armed = false;
			c.glide = null;
			var d = e.deltaY;
			if (e.deltaMode === 1) d *= 16;
			else if (e.deltaMode === 2) d *= c.el.clientHeight;
			c.v += d * 0.55;
			if (c.v > 110) c.v = 110;
			if (c.v < -110) c.v = -110;
			c.start();
		},
		{ passive: false },
	);
	document.addEventListener(
		"touchstart",
		function (e) {
			var c = scrollerFromEvent(e);
			if (c) {
				c.armed = false;
				c.glide = null;
				c.v = 0;
			}
		},
		{ passive: true },
	);
	document.addEventListener("pointerdown", function (e) {
		var c = scrollerFromEvent(e);
		if (c) {
			c.glide = null;
			c.v = 0;
		}
	});
	// scroll does not bubble; capture phase on document still sees it
	document.addEventListener(
		"scroll",
		function (e) {
			var t = e.target;
			if (!t || t.id !== "messages") return;
			var c = controllerFor(t);
			if (c.selfScroll) return;
			c.armed = c.atBottom();
		},
		true,
	);
	document.addEventListener(
		"keydown",
		function (e) {
			if (e.key !== "PageUp" && e.key !== "PageDown") return;
			var el = listEl();
			if (!el || el.clientHeight === 0 || el.offsetParent === null) return;
			var t = e.target;
			var inComposer = t && t.id === "input";
			var inList = t === el || el.contains(t);
			var onBody = t === document.body;
			if (!inComposer && !inList && !onBody) return;
			e.preventDefault();
			controllerFor(el).kick(e.key === "PageDown" ? 1 : -1);
		},
		true,
	);

	function init() {
		var sel = document.getElementById("scrollEasingSel");
		if (sel) {
			sel.value = easingName();
			sel.addEventListener("change", function () {
				setEasing(sel.value);
			});
		}
		var list = listEl();
		if (list) controllerFor(list);
	}
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
	else init();

	window.AAScroll = {
		follow: function (el) {
			var c = controllerFor(el || listEl());
			if (c) c.follow();
		},
		toBottom: function (el) {
			var c = controllerFor(el || listEl());
			if (c) c.toBottom();
		},
		kick: function (dir) {
			var c = controllerFor(listEl());
			if (c) c.kick(dir);
		},
		setEasing: setEasing,
		getEasing: easingName,
	};
	window.aaFollow = function (el) {
		var c = controllerFor(el);
		if (c) c.follow();
	};
	window.aaBottom = function (el) {
		var c = controllerFor(el);
		if (c) c.toBottom();
	};

	// ---- Obsidian Prism skin registers (visual companion layer) ----
	var SKIN_KEY = "aa.skin";
	var SKINS = ["prism-bright", "prism-dark", "classic"];
	function skinName() {
		try {
			var v = localStorage.getItem(SKIN_KEY);
			if (SKINS.indexOf(v) >= 0) return v;
		} catch (e) {
			/* fall through to the document default */
		}
		return document.documentElement.getAttribute("data-skin") || "prism-bright";
	}
	function applySkin(name, skipStore) {
		if (SKINS.indexOf(name) < 0) return;
		document.documentElement.setAttribute("data-skin", name);
		if (!skipStore) {
			try {
				localStorage.setItem(SKIN_KEY, name);
			} catch (e) {
				/* private mode — session-only */
			}
		}
		var s = document.getElementById("skinSel");
		if (s && s.value !== name) s.value = name;
	}
	function wireSkinPicker() {
		var s = document.getElementById("skinSel");
		if (s) {
			s.value = skinName();
			s.addEventListener("change", function () {
				applySkin(s.value);
			});
		}
	}
	applySkin(skinName(), true); // stored register wins over the static default
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireSkinPicker);
	else wireSkinPicker();
	window.AASkin = { set: applySkin, get: skinName };
})();

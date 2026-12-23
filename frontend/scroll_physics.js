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
// app.js hooks: window.aaFollow(el) replaces unconditional
// `el.scrollTop = 1e9` on streaming/send paths; window.aaBottom(el) is the
// deliberate jump (session open). Both fall back gracefully if this file
// failed to load (call sites keep the old assignment as fallback).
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
		this.glide = null; // {mode:'spring'|'tween', ...} programmatic move
		this.over = 0; // rubber-band overshoot px (rendered as transform)
		this.overV = 0;
		this.armed = true; // follow armed (list is at / heading to bottom)
		this.selfScroll = false; // we are the ones moving scrollTop right now
		controllers.push(this);
		this.bind();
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

	Controller.prototype.bind = function () {
		var self = this;
		var el = this.el;

		el.addEventListener(
			"wheel",
			function (e) {
				if (e.ctrlKey) return; // pinch-zoom gesture — leave it alone
				if (reduced) return; // native scrolling for reduced motion
				e.preventDefault();
				self.armed = false; // any user scroll input disarms follow
				self.glide = null;
				var d = e.deltaY;
				if (e.deltaMode === 1) d *= 16; // lines → px
				else if (e.deltaMode === 2) d *= el.clientHeight; // pages → px
				self.v += d * 0.55;
				if (self.v > 110) self.v = 110;
				if (self.v < -110) self.v = -110;
				self.start();
			},
			{ passive: false },
		);

		// Touch keeps native scrolling; it just disarms follow + cancels glide.
		el.addEventListener(
			"touchstart",
			function () {
				self.armed = false;
				self.glide = null;
				self.v = 0;
			},
			{ passive: true },
		);
		el.addEventListener("pointerdown", function () {
			// scrollbar drag or text selection: hand control to the user
			self.glide = null;
			self.v = 0;
		});

		el.addEventListener(
			"scroll",
			function () {
				if (self.selfScroll) return;
				// movement we didn't drive (keyboard native, scrollbar, touch)
				self.armed = self.atBottom();
			},
			{ passive: true },
		);

		document.addEventListener(
			"keydown",
			function (e) {
				if (e.key !== "PageUp" && e.key !== "PageDown") return;
				if (el.clientHeight === 0 || el.offsetParent === null) return; // console hidden
				var t = e.target;
				var inComposer = t && t.id === "input";
				var inList = t === el || el.contains(t);
				var onBody = t === document.body;
				if (!inComposer && !inList && !onBody) return; // other fields keep native keys
				e.preventDefault();
				var dir = e.key === "PageDown" ? 1 : -1;
				self.kick(dir);
			},
			true,
		);
	};

	Controller.prototype.kick = function (dir) {
		this.armed = false;
		this.glide = null;
		if (reduced) {
			this.setTop(this.el.scrollTop + dir * Math.max(140, this.el.clientHeight * 0.36));
			this.armed = this.atBottom();
			return;
		}
		// a paragraph-ish impulse; repeats stack because velocity accumulates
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

	Controller.prototype.stop = function () {
		if (this.raf) cancelAnimationFrame(this.raf);
		this.raf = 0;
	};

	Controller.prototype.tick = function (ts) {
		this.raf = 0;
		if (!this.lastTs) this.lastTs = ts;
		var dtN = Math.min(3, Math.max(0.2, (ts - this.lastTs) / 16.7)); // frame units
		this.lastTs = ts;
		var el = this.el;
		var max = this.maxTop();
		var busy = false;

		// --- programmatic glide (follow / bottom) ---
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
				// tween (expo / jello)
				g.t += (ts - g.startTs) / g.dur;
				var targetNow = g.target();
				if (g.t >= 1) {
					this.setTop(targetNow);
					this.glide = null;
					this.armed = this.atBottom();
				} else {
					var e = g.ease(g.t);
					this.setTop(g.from + (targetNow - g.from) * e);
					busy = true;
				}
			}
		}

		// --- wheel / kick momentum ---
		if (this.v !== 0) {
			var next = el.scrollTop + this.v * dtN;
			this.v *= Math.pow(0.94, dtN); // slippery decel
			if (Math.abs(this.v) < 0.35) this.v = 0;
			if (next < 0) {
				this.overV += this.v * 0.9; // leftover velocity → rubber band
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
			this.armed = this.atBottom() && this.v >= 0 ? this.atBottom() : this.armed;
			if (this.v === 0) this.armed = this.atBottom();
		}

		// --- rubber-band overshoot (spring back, a few oscillations) ---
		if (this.over !== 0 || this.overV !== 0) {
			this.overV += -this.over * 0.16 * dtN; // spring toward 0
			this.overV *= Math.pow(0.70, dtN); // damping → settles, ~2-3 swings
			this.over += this.overV * dtN;
			if (this.over > 90) this.over = 90;
			if (this.over < -90) this.over = -90;
			if (Math.abs(this.over) < 0.4 && Math.abs(this.overV) < 0.4) {
				this.over = 0;
				this.overV = 0;
				el.style.transform = "";
			} else {
				// at the bottom, pushing further down lifts content up (−over)
				var atMax = el.scrollTop >= this.maxTop() - 1;
				var sign = atMax ? -1 : 1;
				el.style.transform = "translateY(" + (sign * this.over).toFixed(1) + "px)";
				busy = true;
			}
		}

		if (busy) this.start();
	};

	// Glide to the live bottom using the selected easing variant.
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

	// Follow discipline: move ONLY if the user is already at the bottom
	// (or a follow glide is already running). Otherwise stay put.
	Controller.prototype.follow = function () {
		if (this.armed || this.atBottom() || (this.glide && this.armed !== false)) {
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
		for (var i = 0; i < controllers.length; i++) if (controllers[i].el === el) return controllers[i];
		return new Controller(el);
	}

	function init() {
		var list = document.getElementById("messages");
		if (list) controllerFor(list);
		var sel = document.getElementById("scrollEasingSel");
		if (sel) {
			sel.value = easingName();
			sel.addEventListener("change", function () {
				setEasing(sel.value);
			});
		}
	}

	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
	else init();

	window.AAScroll = {
		follow: function (el) {
			controllerFor(el || document.getElementById("messages")).follow();
		},
		toBottom: function (el) {
			controllerFor(el || document.getElementById("messages")).toBottom();
		},
		kick: function (dir) {
			var list = document.getElementById("messages");
			if (list) controllerFor(list).kick(dir);
		},
		setEasing: setEasing,
		getEasing: easingName,
	};
	// app.js call-site helpers (guarded there with the old assignment as fallback)
	window.aaFollow = function (el) {
		if (el) controllerFor(el).follow();
	};
	window.aaBottom = function (el) {
		if (el) controllerFor(el).toBottom();
	};
})();

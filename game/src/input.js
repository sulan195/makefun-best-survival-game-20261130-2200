// Keyboard + mouse input. Produces one plain `input` object per frame for sim.step:
// { moveX, moveY, action, attack, craft, eat, mouseX, mouseY, mouseDown, anyKey }
// - moveX/moveY: -1..1 movement vector (WASD or arrows).
// - action: E or Space held (gather / interact with nearest usable thing).
// - attack: mouse click or J (swing weapon at nearest wolf).
// - craft: recipe key pressed this frame ('campfire'|'torch'|'spear'|'palisade'|'signalFire') or null.
// - eat: item kind pressed this frame ('berry'|'fish'|'cookedFish') or null.
// Keys are edge-triggered for craft/eat (one press = one action); movement is level.
const KEYMAP = {
  KeyW: 'up', ArrowUp: 'up',
  KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  KeyE: 'action', Space: 'action',
  KeyJ: 'attack',
  KeyC: 'craftMenu',
  Digit1: 'craft-campfire', Digit2: 'craft-torch', Digit3: 'craft-spear',
  Digit4: 'craft-palisade', Digit5: 'craft-signalFire', Digit6: 'craft-snare',
  KeyQ: 'eat-berry', KeyF: 'eat-fish', KeyG: 'eat-cookedFish',
  KeyH: 'eat-meat', KeyV: 'eat-cookedMeat',
  KeyM: 'mute',
};

export function createInput() {
  const held = new Set();
  const pressed = new Set();
  const input = {
    moveX: 0, moveY: 0,
    action: false, attack: false,
    craft: null, eat: null,
    mouseX: 0, mouseY: 0, mouseDown: false,
    placeX: null, placeY: null,
    anyKey: false, mutePressed: false, craftMenuPressed: false,
  };

  function onKeyDown(e) {
    const name = KEYMAP[e.code];
    if (!name) return;
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (!e.repeat) pressed.add(name);
    held.add(name);
    input.anyKey = true;
  }
  function onKeyUp(e) {
    held.delete(KEYMAP[e.code]);
  }
  function onMouseMove(e) {
    const r = e.target.getBoundingClientRect();
    input.mouseX = e.clientX - r.left;
    input.mouseY = e.clientY - r.top;
  }
  function onMouseDown(e) {
    input.mouseDown = true;
    pressed.add('attack');
    const r = e.target.getBoundingClientRect();
    input.mouseX = e.clientX - r.left;
    input.mouseY = e.clientY - r.top;
  }
  function onMouseUp() {
    input.mouseDown = false;
  }

  return {
    input,
    attach(el) {
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      el.addEventListener('mousemove', onMouseMove);
      el.addEventListener('mousedown', onMouseDown);
      window.addEventListener('mouseup', onMouseUp);
    },
    detach(el) {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      el.removeEventListener('mousemove', onMouseMove);
      el.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
    },
    /** Read the current frame's input, then clear edge-triggered presses. */
    poll() {
      const mx = (held.has('right') ? 1 : 0) - (held.has('left') ? 1 : 0);
      const my = (held.has('down') ? 1 : 0) - (held.has('up') ? 1 : 0);
      const len = Math.hypot(mx, my) || 1;
      input.moveX = mx / len;
      input.moveY = my / len;
      input.action = held.has('action');
      input.attack = pressed.has('attack');
      input.craft = pressed.has('craft-campfire') ? 'campfire'
        : pressed.has('craft-torch') ? 'torch'
        : pressed.has('craft-spear') ? 'spear'
        : pressed.has('craft-palisade') ? 'palisade'
        : pressed.has('craft-signalFire') ? 'signalFire'
        : pressed.has('craft-snare') ? 'snare' : null;
      input.eat = pressed.has('eat-berry') ? 'berry'
        : pressed.has('eat-fish') ? 'fish'
        : pressed.has('eat-cookedFish') ? 'cookedFish'
        : pressed.has('eat-meat') ? 'meat'
        : pressed.has('eat-cookedMeat') ? 'cookedMeat' : null;
      input.mutePressed = pressed.has('mute');
      input.craftMenuPressed = pressed.has('craftMenu');
      pressed.clear();
      return input;
    },
  };
}

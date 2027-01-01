import { NOTE_SETTINGS_MAX, NOTE_WHERE_PHRASE_MAX } from "../cardNotes";

/**
 * How near a picture or control sits to the picked words' whole line to be named beside them, in CSS pixels: a
 * caption's distance from its picture.
 */
const BESIDE_PX = 24;

/**
 * Trusted bridge code: what a card shows around a pick as it stands at that moment (`NoteDrawn`, cardNotes.ts), for
 * a body whose own script draws. The host reads a pick's surroundings from the saved body (cardNoteWhere.ts), which
 * never holds what a script drew, so only the page can say what stood beside it. Spliced into `FRAME_BRIDGE_SCRIPT`
 * before the scripts that make a pick: `drawnAround` is theirs.
 */
export const FRAME_DRAWN_SCRIPT = `
  var DRAWN_CONTROL = 'button,a[href],input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=switch],[role=radio],[role=checkbox],[role=option],[role=slider]';
  var DRAWN_CHOSEN = '[aria-pressed=true],[aria-checked=true],[aria-selected=true],[aria-current]:not([aria-current=false]),input:checked,input[type=range],select';
  var DRAWN_GROUP = 'fieldset,[role=group],[role=radiogroup]';
  var DRAWN_HEADING = 'h1,h2,h3,h4,h5,h6';
  function drawnClean(text) { return (text || '').replace(/\\s+/g, ' ').trim(); }
  function drawnCut(text) { return text.length <= ${NOTE_WHERE_PHRASE_MAX} ? text : text.slice(0, ${NOTE_WHERE_PHRASE_MAX - 1}).trimEnd() + '\\u2026'; }
  function drawnSeen(el) { return el.getClientRects().length > 0 && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true })); }
  function drawnBlock(el) {
    while (el.parentElement && el !== document.body && getComputedStyle(el).display.indexOf('inline') === 0) el = el.parentElement;
    return el;
  }
  // The words an element shows, two blocks' words apart, and where the picked text starts in them. Around a picture
  // (picked is that picture), a drawing's own words are left out.
  function drawnWords(el, picked, offset) {
    var texts = annotationTexts(el), words = '', from = -1, block = null;
    for (var i = 0; i < texts.length; i++) {
      var node = texts[i], own = drawnBlock(node.parentElement);
      if (node !== picked && (!drawnSeen(node.parentElement) || (picked && picked.nodeType === 1 && picked.contains(node)))) continue;
      if (block && own !== block) words += ' ';
      block = own;
      if (node === picked) from = drawnClean(words + node.data.slice(0, offset) + '|').length - 1;
      words += node.data;
    }
    return { words: drawnClean(words), from: from };
  }
  // A line longer than a phrase keeps the picked words, with some before them.
  function drawnLine(said) {
    var max = ${NOTE_WHERE_PHRASE_MAX}, words = said.words;
    if (words.length <= max) return words;
    var from = Math.max(0, Math.min(said.from - 40, words.length - (max - 2)));
    return (from > 0 ? '\\u2026' : '') + words.slice(from, from + max - 2).trim() + (from + max - 2 < words.length ? '\\u2026' : '');
  }
  function drawnLabel(el) { return el.labels && el.labels[0] ? drawnWords(el.labels[0]).words : ''; }
  // :scope >: a drawing, a group and a part go by their own title, legend and caption, since one further in names only
  // what holds it.
  function drawnName(el) {
    var named = drawnClean(el.getAttribute('aria-label'));
    if (named) return named;
    if (el.tagName === 'IMG') return drawnClean(el.getAttribute('alt'));
    if (el.namespaceURI !== document.body.namespaceURI) { var title = el.querySelector(':scope > title'); return title ? drawnClean(title.textContent) : ''; }
    return drawnLabel(el) || (/^(CANVAS|SELECT|TEXTAREA)$/.test(el.tagName) ? '' : drawnWords(el).words) || drawnClean(el.getAttribute('title'));
  }
  function drawnGap(a, b) {
    var x = Math.max(0, a.left - b.right, b.left - a.right), y = Math.max(0, a.top - b.bottom, b.top - a.bottom);
    return Math.sqrt(x * x + y * y);
  }
  // Where the whole line the words are in stands. A caption that wraps is as near its picture from its last row as from
  // its first, though a word there can be nearer the next caption's. A picture, a control or a block ends the line.
  function drawnLineBox(from) {
    var block = drawnBlock(from.parentElement), line = document.createRange();
    line.selectNode(from);
    ['previousNode', 'nextNode'].forEach(function(step) {
      var walk = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT), node;
      walk.currentNode = from;
      while ((node = walk[step]())) {
        if (node.contains(from)) continue;
        var text = node.nodeType === 3, el = text ? node.parentElement : node, thing = el.closest('img,svg,canvas,' + DRAWN_CONTROL);
        if ((thing && !thing.contains(from)) || drawnBlock(el) !== block) break;
        if (text && step === 'nextNode') line.setEndAfter(node); else if (text) line.setStartBefore(node);
      }
    });
    return line.getBoundingClientRect();
  }
  // The picture or control nearest the words' line, in the smallest box that shows a picture or has a control in
  // reach. That box is the words' own even when it names nothing new, such as a banner with no name or its caption's:
  // the next box out holds a neighbour's.
  function drawnBeside(from, said) {
    var rect = from.nodeType === 3 ? drawnLineBox(from) : from.getBoundingClientRect();
    for (var box = from.parentElement; box; box = box.parentElement) {
      var nearest = null, gap = ${BESIDE_PX}, tied = false, shows = false;
      box.querySelectorAll('img,svg,canvas,' + DRAWN_CONTROL).forEach(function(el) {
        if (el.contains(from) || el.parentElement.closest('svg,' + DRAWN_CONTROL) || !drawnSeen(el)) return;
        var away = drawnGap(rect, el.getBoundingClientRect());
        if (!el.matches(DRAWN_CONTROL)) shows = true;
        if (away > gap) return;
        tied = Boolean(nearest) && away === gap;
        gap = away; nearest = el;
      });
      var name = nearest && !tied ? drawnName(nearest) : '';
      if (name && said.indexOf(name) < 0) return { picture: !nearest.matches(DRAWN_CONTROL), name: name };
      if (nearest || shows) return null;
    }
    return null;
  }
  // The last heading over the pick that stands alone. One passed over, in a box with other words, may be the pick's own
  // or a neighbour's, so past it only a higher heading is sure to be over both.
  function drawnHeading(from) {
    var own = (from.nodeType === 3 ? from.parentElement : from).closest(DRAWN_HEADING), level = own ? Number(own.tagName[1]) : 7;
    for (var el = own || from; el && el !== document.body; el = el.parentElement)
      for (var before = el.previousElementSibling; before; before = before.previousElementSibling) {
        var over = [before].concat(Array.from(before.querySelectorAll(DRAWN_HEADING))).filter(function(heading) {
          return heading.matches(DRAWN_HEADING) && Number(heading.tagName[1]) < level && drawnSeen(heading) && drawnWords(heading).words;
        });
        if (over.length && drawnWords(over[0]).words === drawnWords(before).words) return drawnWords(before).words;
        over.forEach(function(heading) { level = Math.min(level, Number(heading.tagName[1])); });
      }
    return '';
  }
  // A group's own name: its legend or label, else the words just before it, bare ones too, where they are no longer
  // than a phrase. A mark between two controls, such as a bar, is no word.
  function drawnGroup(control) {
    var group = control.closest(DRAWN_GROUP + ',[role=tablist]');
    if (group) {
      var legend = group.querySelector(':scope > legend'), named = legend ? drawnWords(legend).words : drawnClean(group.getAttribute('aria-label'));
      if (named) return named;
    }
    for (var el = control, up = 0; el && el !== document.body && up < 3; el = el.parentElement, up++)
      for (var before = el.previousSibling; before; before = before.previousSibling) {
        var element = before.nodeType === 1;
        if (element && before.matches(DRAWN_CONTROL)) continue;
        if (element && before.querySelector(DRAWN_CONTROL)) return '';
        var words = element ? drawnWords(before).words : before.nodeType === 3 ? drawnClean(before.data) : '';
        if (/\\p{L}/u.test(words)) return words.length <= ${NOTE_WHERE_PHRASE_MAX} ? words : '';
      }
    return '';
  }
  function drawnSetting(control) {
    if (control.tagName === 'SELECT' || control.type === 'range') {
      var chosen = control.tagName === 'SELECT' ? drawnClean(Array.from(control.selectedOptions, function(option) { return option.textContent; }).join(', ')) : control.value;
      var named = drawnName(control) || drawnGroup(control);
      return chosen && named ? named + ': ' + chosen : chosen;
    }
    var name = drawnName(control), group = drawnGroup(control);
    return name && group ? group + ': ' + name : name;
  }
  // What the preview's controls are set to: those nearest the pick first, out to the pick's part, or past it to the
  // first box that holds any. A field the card's answer carries outside that part is an answer, not a setting.
  function drawnSettings(from, part) {
    var found = [], within = true;
    for (var box = from; box; box = box.parentElement) {
      box.querySelectorAll(DRAWN_CHOSEN).forEach(function(control) {
        var seen = drawnSeen(control) || (control.labels && control.labels[0] && drawnSeen(control.labels[0]));
        if (found.indexOf(control) < 0 && seen && (within || !control.name)) found.push(control);
      });
      if (box === part) within = false;
      if (!within && found.length) break;
    }
    return found.map(drawnSetting).filter(Boolean).slice(0, ${NOTE_SETTINGS_MAX}).map(drawnCut);
  }
  function drawnPart(from) {
    for (var el = from; el && el !== document.body; el = el.parentElement) {
      if (el.matches(DRAWN_CONTROL + ',' + DRAWN_GROUP + ',img,canvas')) continue;
      var caption = el.tagName === 'FIGURE' ? el.querySelector(':scope > figcaption') : null;
      var name = drawnClean(el.getAttribute('aria-label')) || (caption && !caption.contains(from) ? drawnWords(caption).words : '');
      if (name) return name;
    }
    return '';
  }
  // from: the picked words' first text node, a picture, or the picked part itself.
  function drawnAround(from, offset, part, picked) {
    if (!document.body.querySelector('script')) return undefined;
    var words = from.nodeType === 3, el = words ? from.parentElement : from, around = {}, line = '';
    if (words || el !== part) {
      var nearest = words ? drawnBlock(el) : el.parentElement;
      for (var box = nearest; box && box !== document.body && (box === nearest || box !== part); box = box.parentElement) {
        var others = Array.from(box.querySelectorAll('img,svg,canvas')).filter(function(other) { return !other.contains(from) && (words || !el.contains(other)) && drawnSeen(other); });
        if (!words && others.length) break;
        var said = drawnWords(box, from, offset);
        if (said.words && said.words !== picked) line = drawnLine(said);
        if (line || others.length || (!words && said.words)) break;
      }
      var control = el.closest(DRAWN_CONTROL), group = el.closest(DRAWN_GROUP), beside = words || !line ? drawnBeside(from, line || picked) : null;
      if (control) around.on = drawnCut(drawnName(control));
      if (beside) around[beside.picture ? 'picture' : 'control'] = drawnCut(beside.name);
      if (group) around.question = drawnCut(drawnGroup(group));
      around.line = line;
    }
    around.heading = drawnCut(drawnHeading(from));
    around.part = drawnCut(drawnPart(words || el === part ? el : el.parentElement));
    around.settings = drawnSettings(el, part);
    Object.keys(around).forEach(function(key) { if (!around[key].length) delete around[key]; });
    return Object.keys(around).length ? around : undefined;
  }
`;

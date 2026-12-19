import DOMPurify from 'dompurify';

export interface SvgTextItem {
  index: number;
  text: string;
}

export interface SvgLayerItem {
  layerKey: string;
  id: string;
  label: string;
  visible: boolean;
  fill: string;
  stroke: string;
  textNodes: SvgTextItem[];
}

export interface ParsedSvgState {
  sanitizedSvg: string;
  viewBox: string;
  layers: SvgLayerItem[];
}

export function sanitizeSvgMarkup(rawSvg: string): string {
  return DOMPurify.sanitize(rawSvg, {
    USE_PROFILES: { svg: true },
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'onfocus']
  });
}

export function parseSvgLayers(rawSvg: string): ParsedSvgState {
  const sanitized = sanitizeSvgMarkup(rawSvg);
  const parser = new DOMParser();
  const doc = parser.parseFromString(sanitized, 'image/svg+xml');
  const svgEl = doc.querySelector('svg');

  if (!svgEl) {
    return {
      sanitizedSvg: sanitized,
      viewBox: '0 0 1200 720',
      layers: []
    };
  }

  const viewBox = svgEl.getAttribute('viewBox') || '0 0 1200 720';
  const groupEls = Array.from(svgEl.children).filter((el) => el.tagName.toLowerCase() === 'g');

  // If model emitted flat elements without top-level <g>, wrap into a single group so Layer Studio works reliably
  if (groupEls.length === 0) {
    const wrapper = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
    wrapper.setAttribute('id', 'layer_root');
    wrapper.setAttribute('data-layer-name', 'Root Diagram Layer');
    while (svgEl.firstChild) {
      wrapper.appendChild(svgEl.firstChild);
    }
    svgEl.appendChild(wrapper);
  }

  const finalGroups = Array.from(svgEl.children).filter((el) => el.tagName.toLowerCase() === 'g');
  const layers: SvgLayerItem[] = finalGroups.map((g, idx) => {
    const key = g.getAttribute('data-layer-key') || g.getAttribute('id') || `layer_${idx + 1}`;
    g.setAttribute('data-layer-key', key);
    const id = g.getAttribute('id') || key;
    const label = g.getAttribute('data-layer-name') || g.getAttribute('aria-label') || id.replace(/[_-]+/g, ' ');
    const visible =
      g.getAttribute('display') !== 'none' && (g as SVGElement).style?.display !== 'none';

    const firstShape = g.querySelector('rect, path, circle, polygon, ellipse');
    const fill = g.getAttribute('fill') || firstShape?.getAttribute('fill') || '#2563EB';
    const stroke = g.getAttribute('stroke') || firstShape?.getAttribute('stroke') || '#1E293B';

    const textEls = Array.from(g.querySelectorAll('text'));
    const textNodes: SvgTextItem[] = textEls.map((t, tIdx) => ({
      index: tIdx,
      text: t.textContent ?? ''
    }));

    return {
      layerKey: key,
      id,
      label,
      visible,
      fill: fill.startsWith('#') ? fill : '#2563EB',
      stroke: stroke.startsWith('#') ? stroke : '#1E293B',
      textNodes
    };
  });

  const serializer = new XMLSerializer();
  return {
    sanitizedSvg: sanitizeSvgMarkup(serializer.serializeToString(svgEl)),
    viewBox,
    layers
  };
}

export function applyLayerEdits(
  currentSvg: string,
  action:
    | { type: 'toggle'; layerKey: string }
    | { type: 'move'; layerKey: string; direction: 'up' | 'down' }
    | { type: 'recolor'; layerKey: string; fill?: string; stroke?: string }
    | { type: 'editText'; layerKey: string; textIndex: number; value: string }
): ParsedSvgState {
  const sanitized = sanitizeSvgMarkup(currentSvg);
  const parser = new DOMParser();
  const doc = parser.parseFromString(sanitized, 'image/svg+xml');
  const svgEl = doc.querySelector('svg');
  if (!svgEl) return parseSvgLayers(sanitized);

  const groups = Array.from(svgEl.children).filter((el) => el.tagName.toLowerCase() === 'g');
  const targetIdx = groups.findIndex(
    (g, i) => (g.getAttribute('data-layer-key') || g.getAttribute('id') || `layer_${i + 1}`) === action.layerKey
  );
  if (targetIdx === -1) return parseSvgLayers(sanitized);
  const target = groups[targetIdx];

  if (action.type === 'toggle') {
    const isHidden = target.getAttribute('display') === 'none';
    if (isHidden) {
      target.removeAttribute('display');
    } else {
      target.setAttribute('display', 'none');
    }
  } else if (action.type === 'move') {
    if (action.direction === 'up' && targetIdx > 0) {
      svgEl.insertBefore(target, groups[targetIdx - 1]);
    } else if (action.direction === 'down' && targetIdx < groups.length - 1) {
      svgEl.insertBefore(groups[targetIdx + 1], target);
    }
  } else if (action.type === 'recolor') {
    if (action.fill) {
      const shapes = target.querySelectorAll('rect, path, circle, polygon, ellipse');
      shapes.forEach((shape) => {
        if (shape.getAttribute('fill') !== 'none') {
          shape.setAttribute('fill', action.fill!);
        }
      });
    }
    if (action.stroke) {
      const shapes = target.querySelectorAll('rect, path, circle, polygon, ellipse, line, polyline');
      shapes.forEach((shape) => {
        if (shape.getAttribute('stroke') && shape.getAttribute('stroke') !== 'none') {
          shape.setAttribute('stroke', action.stroke!);
        }
      });
    }
  } else if (action.type === 'editText') {
    const textEls = Array.from(target.querySelectorAll('text'));
    if (textEls[action.textIndex]) {
      textEls[action.textIndex].textContent = action.value;
    }
  }

  const serializer = new XMLSerializer();
  return parseSvgLayers(serializer.serializeToString(svgEl));
}

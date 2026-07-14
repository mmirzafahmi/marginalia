import { useEffect, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";

// react-pdf needs a "worker" (a background script from pdf.js that does the
// heavy parsing). This line points it at the copy that ships with the library,
// so versions always match. Vite bundles the worker file automatically.
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

const COLORS = ["#facc15", "#f87171", "#4ade80", "#60a5fa"];
const PAGE_WIDTH = 620; // pixels; the page renders at this width

// Flip a rectangle so width/height are always positive (user may drag up/left).
function normRect(a) {
  let { x, y, w, h } = a;
  if (w < 0) {
    x += w;
    w = -w;
  }
  if (h < 0) {
    y += h;
    h = -h;
  }
  return { x, y, w, h };
}

export default function PdfViewer({ fileUrl, fileName, onAnnotationsChange }) {
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  const [tool, setTool] = useState("none"); // none | highlight | pen
  const [color, setColor] = useState(COLORS[0]);
  const [annotations, setAnnotations] = useState({}); // { [page]: [ann, ...] }
  const [draft, setDraft] = useState(null); // annotation being drawn right now

  const svgRef = useRef(null);
  const pdfRef = useRef(null); // the loaded pdf.js document (for reading text)
  const storageKey = `annotations:${fileName}`;

  // Load this file's saved annotations (and reset to page 1) when it changes.
  useEffect(() => {
    setPage(1);
    try {
      const saved = localStorage.getItem(storageKey);
      setAnnotations(saved ? JSON.parse(saved) : {});
    } catch {
      setAnnotations({});
    }
  }, [storageKey]);

  // Save to the browser whenever annotations change, so they survive reloads,
  // and report them up to the app so the chat can send them to the model.
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(annotations));
    onAnnotationsChange?.(annotations);
  }, [annotations, storageKey, onAnnotationsChange]);

  // Read the words that fall inside a highlight box, so the model can "see"
  // what you highlighted. pdf.js gives every text item with a position; we
  // keep the items whose center lands inside the box. Coordinates here are
  // normalized to 0..1 to match how annotations are stored.
  async function extractText(pageNum, rect) {
    const pdf = pdfRef.current;
    if (!pdf) return "";
    try {
      const p = await pdf.getPage(pageNum);
      const viewport = p.getViewport({ scale: 1 });
      const { items } = await p.getTextContent();
      const vw = viewport.width;
      const vh = viewport.height;
      const words = [];
      for (const item of items) {
        if (!item.str || !item.str.trim()) continue;
        // Map the text item into device coordinates (top-left origin).
        const t = pdfjs.Util.transform(viewport.transform, item.transform);
        const fontH = Math.hypot(t[2], t[3]); // text height in px
        const x0 = t[4] / vw;
        const y0 = (t[5] - fontH) / vh; // t[5] is the baseline; top = baseline - height
        const w = item.width / vw;
        const cx = x0 + w / 2;
        const cy = y0 + fontH / vh / 2;
        if (cx >= rect.x && cx <= rect.x + rect.w && cy >= rect.y && cy <= rect.y + rect.h) {
          words.push(item.str);
        }
      }
      return words.join(" ").replace(/\s+/g, " ").trim();
    } catch {
      return "";
    }
  }

  const pageAnns = annotations[page] || [];

  function setPageAnns(updater) {
    setAnnotations((all) => ({ ...all, [page]: updater(all[page] || []) }));
  }

  // Convert a mouse event to coordinates in the 0..1 range (relative to the
  // page). Using 0..1 means annotations scale correctly at any page size.
  function pointFromEvent(e) {
    const r = svgRef.current.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / r.width,
      y: (e.clientY - r.top) / r.height,
    };
  }

  function handleDown(e) {
    if (tool === "none") return;
    const p = pointFromEvent(e);
    if (tool === "highlight") setDraft({ type: "highlight", color, x: p.x, y: p.y, w: 0, h: 0 });
    if (tool === "pen") setDraft({ type: "pen", color, points: [p] });
  }

  function handleMove(e) {
    if (!draft) return;
    const p = pointFromEvent(e);
    if (draft.type === "highlight") setDraft({ ...draft, w: p.x - draft.x, h: p.y - draft.y });
    if (draft.type === "pen") setDraft({ ...draft, points: [...draft.points, p] });
  }

  function handleUp() {
    if (!draft) return;
    const ann = { ...draft, id: `${Date.now()}-${Math.round(Math.random() * 1e6)}` };

    if (ann.type === "highlight") {
      const rect = normRect(ann);
      if (rect.w < 0.005 || rect.h < 0.005) {
        setDraft(null); // drag was too small to count as a real highlight
        return;
      }
      const note = window.prompt("Add a note for this highlight (optional):", "") || "";
      setDraft(null);
      // Read the text under the box so the model can "see" what was
      // highlighted, then save the finished annotation.
      extractText(page, rect).then((text) => {
        setPageAnns((list) => [...list, { ...ann, ...rect, note, text }]);
      });
      return;
    }

    if (ann.type === "pen" && ann.points.length < 2) {
      setDraft(null); // fewer than 2 points isn't a visible stroke
      return;
    }

    setPageAnns((list) => [...list, ann]);
    setDraft(null);
  }

  function undo() {
    setPageAnns((list) => list.slice(0, -1));
  }

  function clearPage() {
    if (pageAnns.length && window.confirm("Clear all annotations on this page?")) {
      setPageAnns(() => []);
    }
  }

  function renderAnn(a, key) {
    if (a.type === "highlight") {
      const r = normRect(a);
      return (
        <g key={a.id || key}>
          <rect x={r.x} y={r.y} width={r.w} height={r.h} fill={a.color} opacity="0.3" />
          {a.note ? <title>{a.note}</title> : null}
        </g>
      );
    }
    if (a.type === "pen") {
      const pts = a.points.map((p) => `${p.x},${p.y}`).join(" ");
      return (
        <polyline
          key={a.id || key}
          points={pts}
          fill="none"
          stroke={a.color}
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      );
    }
    return null;
  }

  const noteCount = pageAnns.filter((a) => a.type === "highlight" && a.note).length;

  return (
    <div className="viewer">
      {/* Toolbar */}
      <div className="toolbar">
        <div className="tools">
          <button className={tool === "none" ? "on" : ""} onClick={() => setTool("none")} title="Cursor">🖱️</button>
          <button className={tool === "highlight" ? "on" : ""} onClick={() => setTool("highlight")} title="Highlight box">🟨</button>
          <button className={tool === "pen" ? "on" : ""} onClick={() => setTool("pen")} title="Freehand pen">✏️</button>
        </div>
        <div className="colors">
          {COLORS.map((c) => (
            <button
              key={c}
              className={`swatch ${color === c ? "on" : ""}`}
              style={{ background: c }}
              onClick={() => setColor(c)}
              title={c}
            />
          ))}
        </div>
        <div className="tools">
          <button onClick={undo} disabled={!pageAnns.length}>Undo</button>
          <button onClick={clearPage} disabled={!pageAnns.length}>Clear</button>
        </div>
      </div>

      {/* Page navigation */}
      <div className="pagenav">
        <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>‹ Prev</button>
        <span>Page {page} / {numPages || "…"}{noteCount ? ` · ${noteCount} note(s)` : ""}</span>
        <button onClick={() => setPage((p) => Math.min(numPages, p + 1))} disabled={page >= numPages}>Next ›</button>
      </div>

      {/* The PDF page with an annotation layer drawn on top */}
      <div className="page-scroll">
        <Document
          file={fileUrl}
          onLoadSuccess={(pdf) => {
            pdfRef.current = pdf;
            setNumPages(pdf.numPages);
          }}
          loading="Loading PDF…"
          error="Could not load this PDF."
        >
          <div className="page-wrap">
            <Page
              pageNumber={page}
              width={PAGE_WIDTH}
              renderTextLayer={false}
              renderAnnotationLayer={false}
            />
            <svg
              ref={svgRef}
              className="annot-layer"
              viewBox="0 0 1 1"
              preserveAspectRatio="none"
              onMouseDown={handleDown}
              onMouseMove={handleMove}
              onMouseUp={handleUp}
              onMouseLeave={handleUp}
              style={{ cursor: tool === "none" ? "default" : "crosshair" }}
            >
              {pageAnns.map(renderAnn)}
              {draft && renderAnn(draft, "draft")}
            </svg>
          </div>
        </Document>
      </div>

      <p className="hint">
        Highlights with notes show the note on hover. Annotations are saved in
        your browser per file.
      </p>
    </div>
  );
}

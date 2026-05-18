import { useEffect, useRef, useState, useCallback } from "react";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

// ─── Types ──────────────────────────────────────────────────────────

export interface ClauseHighlight {
  id: string;
  title: string;
  type: string;
  exactQuote: string; // verbatim text from the PDF for matching
  color?: string;
}

interface TextMatch {
  pageIndex: number;
  rects: DOMRect[];
  clauseId: string;
  color: string;
}

// ─── Color palette for clause types ─────────────────────────────────

const CLAUSE_COLORS: Record<string, string> = {
  obligation: "rgba(59, 130, 246, 0.28)",       // blue
  right: "rgba(34, 197, 94, 0.28)",             // green
  condition: "rgba(234, 179, 8, 0.28)",          // yellow
  definition: "rgba(168, 85, 247, 0.28)",        // purple
  termination: "rgba(239, 68, 68, 0.28)",        // red
  indemnification: "rgba(249, 115, 22, 0.28)",   // orange
  confidentiality: "rgba(20, 184, 166, 0.28)",   // teal
  other: "rgba(107, 114, 128, 0.28)",            // gray
};

const CLAUSE_BORDER_COLORS: Record<string, string> = {
  obligation: "rgba(59, 130, 246, 0.7)",
  right: "rgba(34, 197, 94, 0.7)",
  condition: "rgba(234, 179, 8, 0.7)",
  definition: "rgba(168, 85, 247, 0.7)",
  termination: "rgba(239, 68, 68, 0.7)",
  indemnification: "rgba(249, 115, 22, 0.7)",
  confidentiality: "rgba(20, 184, 166, 0.7)",
  other: "rgba(107, 114, 128, 0.7)",
};

function getClauseColor(type: string): string {
  return CLAUSE_COLORS[type.toLowerCase()] || CLAUSE_COLORS.other;
}

function getClauseBorderColor(type: string): string {
  return CLAUSE_BORDER_COLORS[type.toLowerCase()] || CLAUSE_BORDER_COLORS.other;
}

// ─── Component ──────────────────────────────────────────────────────

interface PdfHighlightViewerProps {
  pdfUrl: string;
  clauses?: ClauseHighlight[];
  activeClauseId?: string | null;
  onClauseClick?: (clauseId: string) => void;
}

export default function PdfHighlightViewer({
  pdfUrl,
  clauses = [],
  activeClauseId,
  onClauseClick,
}: PdfHighlightViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1.3);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const highlightLayerRef = useRef<HTMLDivElement>(null);
  const [pageTextItems, setPageTextItems] = useState<any[]>([]);
  const [matches, setMatches] = useState<TextMatch[]>([]);

  // Load PDF document
  useEffect(() => {
    if (!pdfUrl) return;

    let cancelled = false;

    async function loadPdf() {
      try {
        setLoading(true);
        setError(null);

        const pdfjsLib = await import("pdfjs-dist");
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/build/pdf.worker.mjs",
          import.meta.url
        ).toString();

        const loadingTask = pdfjsLib.getDocument(pdfUrl);
        const doc = await loadingTask.promise;

        if (!cancelled) {
          setPdfDoc(doc);
          setNumPages(doc.numPages);
          setCurrentPage(1);
        }
      } catch (err) {
        console.error("Failed to load PDF:", err);
        if (!cancelled) {
          setError("Failed to load PDF document");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadPdf();
    return () => { cancelled = true; };
  }, [pdfUrl]);

  // Render current page
  const renderPage = useCallback(async () => {
    if (!pdfDoc || !canvasRef.current) return;

    try {
      const page = await pdfDoc.getPage(currentPage);
      const viewport = page.getViewport({ scale });
      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      await page.render({ canvasContext: ctx, viewport }).promise;

      // Build text layer for highlighting
      const textContent = await page.getTextContent();
      setPageTextItems(textContent.items);

      // Render text layer
      if (textLayerRef.current) {
        textLayerRef.current.innerHTML = "";
        textLayerRef.current.style.width = `${viewport.width}px`;
        textLayerRef.current.style.height = `${viewport.height}px`;

        for (const item of textContent.items as any[]) {
          if (!item.str) continue;

          const tx = item.transform;
          const fontSize = Math.sqrt(tx[0] * tx[0] + tx[1] * tx[1]);
          const x = tx[4];
          const y = viewport.height - tx[5] - fontSize;

          const span = document.createElement("span");
          span.textContent = item.str;
          span.style.position = "absolute";
          span.style.left = `${x}px`;
          span.style.top = `${y}px`;
          span.style.fontSize = `${fontSize}px`;
          span.style.fontFamily = "sans-serif";
          span.style.transformOrigin = "0 0";
          span.style.color = "transparent";
          span.style.whiteSpace = "pre";
          if (item.width) {
            span.style.width = `${item.width * scale}px`;
            span.style.letterSpacing = `${(item.width * scale - span.offsetWidth) / Math.max(item.str.length - 1, 1)}px`;
          }

          textLayerRef.current.appendChild(span);
        }
      }
    } catch (err) {
      console.error("Error rendering page:", err);
    }
  }, [pdfDoc, currentPage, scale]);

  useEffect(() => {
    renderPage();
  }, [renderPage]);

  // Find and highlight clause matches on the current page
  useEffect(() => {
    if (!pageTextItems.length || !clauses.length || !pdfDoc) {
      setMatches([]);
      return;
    }

    // Build the full page text from items
    const fullPageText = pageTextItems
      .map((item: any) => item.str || "")
      .join(" ")
      .toLowerCase();

    const foundMatches: TextMatch[] = [];

    for (const clause of clauses) {
      if (!clause.exactQuote || clause.exactQuote.length < 10) continue;

      // Normalize the search text
      const searchText = clause.exactQuote.toLowerCase().trim();
      // Use first 80 chars for matching to handle slight variations
      const searchSnippet = searchText.slice(0, 80);

      if (fullPageText.includes(searchSnippet)) {
        const color = clause.color || getClauseColor(clause.type);
        foundMatches.push({
          pageIndex: currentPage - 1,
          rects: [],
          clauseId: clause.id,
          color,
        });
      }
    }

    setMatches(foundMatches);
  }, [pageTextItems, clauses, currentPage, pdfDoc]);

  // Render highlights on the highlight layer
  useEffect(() => {
    if (!highlightLayerRef.current || !canvasRef.current) return;

    const hlLayer = highlightLayerRef.current;
    hlLayer.innerHTML = "";

    if (!matches.length || !pageTextItems.length) return;

    // For each matched clause, find the text items that contain it and highlight
    for (const match of matches) {
      const clause = clauses.find((c) => c.id === match.clauseId);
      if (!clause || !clause.exactQuote) continue;

      const searchText = clause.exactQuote.toLowerCase().trim();
      const searchSnippet = searchText.slice(0, 80);

      // Find which text items contain parts of the search text
      let runningText = "";
      let matchStart = -1;
      let matchedItems: any[] = [];

      for (let i = 0; i < pageTextItems.length; i++) {
        const item = pageTextItems[i] as any;
        const prevLength = runningText.length;
        runningText += (item.str || "") + " ";

        if (matchStart === -1) {
          const idx = runningText.toLowerCase().indexOf(searchSnippet);
          if (idx !== -1) {
            matchStart = idx;
            // Collect items from where the match started
            let accum = "";
            for (let j = 0; j <= i; j++) {
              const prevAccum = accum;
              accum += (pageTextItems[j] as any).str + " ";
              if (prevAccum.length <= matchStart && accum.length > matchStart) {
                // This item contains the start of the match
                for (let k = j; k <= Math.min(i + 3, pageTextItems.length - 1); k++) {
                  matchedItems.push(pageTextItems[k]);
                }
                break;
              }
            }
            break;
          }
        }
      }

      if (matchedItems.length === 0) continue;

      // Get viewport info for positioning
      const canvas = canvasRef.current!;
      const viewport = {
        height: canvas.height,
        width: canvas.width,
      };

      // Draw highlight rectangles for matched items
      for (const item of matchedItems) {
        if (!item.transform || !item.str) continue;

        const tx = item.transform;
        const fontSize = Math.sqrt(tx[0] * tx[0] + tx[1] * tx[1]);
        const x = tx[4];
        const y = viewport.height - tx[5] - fontSize;
        const width = (item.width || item.str.length * fontSize * 0.6) * scale;
        const height = fontSize * 1.3;

        const isActive = activeClauseId === clause.id;
        const bgColor = clause.color || getClauseColor(clause.type);
        const borderColor = getClauseBorderColor(clause.type);

        const div = document.createElement("div");
        div.className = `pdf-highlight ${isActive ? "pdf-highlight-active" : ""}`;
        div.dataset.clauseId = clause.id;
        div.style.position = "absolute";
        div.style.left = `${x}px`;
        div.style.top = `${y}px`;
        div.style.width = `${width}px`;
        div.style.height = `${height}px`;
        div.style.backgroundColor = bgColor;
        div.style.borderRadius = "2px";
        div.style.cursor = "pointer";
        div.style.transition = "all 0.3s ease";
        div.style.pointerEvents = "auto";
        div.style.mixBlendMode = "multiply";

        if (isActive) {
          div.style.backgroundColor = bgColor.replace("0.28", "0.5");
          div.style.border = `2px solid ${borderColor}`;
          div.style.boxShadow = `0 0 8px ${borderColor}`;
        }

        div.addEventListener("click", (e) => {
          e.stopPropagation();
          onClauseClick?.(clause.id);
        });

        hlLayer.appendChild(div);
      }
    }
  }, [matches, clauses, activeClauseId, pageTextItems, scale, onClauseClick]);

  // Scroll to active clause (find its page)
  useEffect(() => {
    if (!activeClauseId || !pdfDoc || !clauses.length) return;

    const clause = clauses.find((c) => c.id === activeClauseId);
    if (!clause || !clause.exactQuote) return;

    // Search all pages for this clause
    async function findClausePage() {
      const searchText = clause!.exactQuote.toLowerCase().trim().slice(0, 80);

      for (let p = 1; p <= pdfDoc.numPages; p++) {
        const page = await pdfDoc.getPage(p);
        const textContent = await page.getTextContent();
        const pageFullText = textContent.items
          .map((item: any) => item.str || "")
          .join(" ")
          .toLowerCase();

        if (pageFullText.includes(searchText)) {
          if (p !== currentPage) {
            setCurrentPage(p);
          }
          // Scroll highlight into view after render
          setTimeout(() => {
            const el = highlightLayerRef.current?.querySelector(
              `[data-clause-id="${activeClauseId}"]`
            );
            el?.scrollIntoView({ behavior: "smooth", block: "center" });
          }, 300);
          return;
        }
      }
    }

    findClausePage();
  }, [activeClauseId, pdfDoc, clauses]);

  // Navigation handlers
  const goToPage = (page: number) => {
    if (page >= 1 && page <= numPages) setCurrentPage(page);
  };

  const zoomIn = () => setScale((s) => Math.min(s + 0.2, 3));
  const zoomOut = () => setScale((s) => Math.max(s - 0.2, 0.5));

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full bg-muted/30">
        <div className="text-center space-y-3">
          <Loader2 className="h-8 w-8 animate-spin mx-auto text-muted-foreground" />
          <p className="text-sm text-muted-foreground">Loading PDF...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full bg-muted/30">
        <p className="text-sm text-destructive">{error}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-muted/30">
      {/* Toolbar */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-background/80 backdrop-blur-sm shrink-0">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => goToPage(currentPage - 1)}
            disabled={currentPage <= 1}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-xs text-muted-foreground min-w-[80px] text-center">
            Page {currentPage} of {numPages}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => goToPage(currentPage + 1)}
            disabled={currentPage >= numPages}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={zoomOut}>
            <ZoomOut className="h-4 w-4" />
          </Button>
          <span className="text-xs text-muted-foreground min-w-[40px] text-center">
            {Math.round(scale * 100)}%
          </span>
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={zoomIn}>
            <ZoomIn className="h-4 w-4" />
          </Button>
        </div>

        {/* Clause legend */}
        {clauses.length > 0 && (
          <div className="hidden md:flex items-center gap-2 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: "rgba(59, 130, 246, 0.6)" }} />
              Clauses
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: "rgba(239, 68, 68, 0.6)" }} />
              Risks
            </span>
          </div>
        )}
      </div>

      {/* PDF content */}
      <div ref={containerRef} className="flex-1 overflow-auto flex justify-center p-4">
        <div className="relative" style={{ width: "fit-content" }}>
          <canvas ref={canvasRef} className="shadow-lg rounded" />
          {/* Text selection layer */}
          <div
            ref={textLayerRef}
            className="absolute top-0 left-0 select-text"
            style={{ pointerEvents: "none" }}
          />
          {/* Highlight overlay layer */}
          <div
            ref={highlightLayerRef}
            className="absolute top-0 left-0"
            style={{
              width: canvasRef.current?.style.width,
              height: canvasRef.current?.style.height,
              pointerEvents: "none",
            }}
          />
        </div>
      </div>
    </div>
  );
}

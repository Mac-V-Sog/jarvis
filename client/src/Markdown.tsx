import { type ReactNode } from "react";

interface InlineToken {
  type:
    | "text"
    | "bold"
    | "italic"
    | "bolditalic"
    | "code"
    | "strike"
    | "link"
    | "br";
  text?: string;
  url?: string;
}

const INLINE_REGEX =
  /(`([^`]+)`)|\*\*\*([^*]+)\*\*\*|\*\*([^*]+)\*\*|__([^_]+)__|(?:\*([^*]+)\*|_([^_]+)_)|~~([^~]+)~~|\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g;

function parseInlineTokens(raw: string): InlineToken[] {
  const lines = raw.split("\n");
  const result: InlineToken[] = [];

  for (let l = 0; l < lines.length; l++) {
    if (l > 0) result.push({ type: "br" });
    const line = lines[l];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    INLINE_REGEX.lastIndex = 0;

    while ((match = INLINE_REGEX.exec(line)) !== null) {
      if (match.index > lastIndex) {
        result.push({ type: "text", text: line.slice(lastIndex, match.index) });
      }
      if (match[2] !== undefined) {
        result.push({ type: "code", text: match[2] });
      } else if (match[3] !== undefined) {
        result.push({ type: "bolditalic", text: match[3] });
      } else if (match[4] !== undefined || match[5] !== undefined) {
        result.push({ type: "bold", text: match[4] ?? match[5] });
      } else if (match[6] !== undefined || match[7] !== undefined) {
        result.push({ type: "italic", text: match[6] ?? match[7] });
      } else if (match[8] !== undefined) {
        result.push({ type: "strike", text: match[8] });
      } else if (match[9] !== undefined && match[10] !== undefined) {
        result.push({ type: "link", text: match[9], url: match[10] });
      }
      lastIndex = INLINE_REGEX.lastIndex;
    }
    if (lastIndex < line.length) {
      result.push({ type: "text", text: line.slice(lastIndex) });
    }
  }
  return result;
}

function renderInline(raw: string, keyPrefix: string): ReactNode[] {
  const tokens = parseInlineTokens(raw);
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (token.type) {
      case "bold":
        return <strong key={key}>{token.text}</strong>;
      case "italic":
        return <em key={key}>{token.text}</em>;
      case "bolditalic":
        return (
          <strong key={key}>
            <em>{token.text}</em>
          </strong>
        );
      case "code":
        return <code key={key}>{token.text}</code>;
      case "strike":
        return <del key={key}>{token.text}</del>;
      case "link":
        return (
          <a key={key} href={token.url} target="_blank" rel="noreferrer">
            {token.text}
          </a>
        );
      case "br":
        return <br key={key} />;
      case "text":
      default:
        return token.text ?? "";
    }
  });
}

type Block =
  | { type: "code"; lang: string; code: string }
  | { type: "heading"; level: number; text: string }
  | { type: "hr" }
  | { type: "blockquote"; text: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "p"; text: string };

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Code block
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Empty line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        text: headingMatch[2],
      });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(\*{3,}|-{3,}|_{3,})$/.test(line.trim())) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith("> ") || line === ">") {
      const quoteLines: string[] = [];
      while (
        i < lines.length &&
        (lines[i].startsWith("> ") || lines[i] === ">")
      ) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", text: quoteLines.join("\n") });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push({ type: "ol", items });
      continue;
    }

    // Paragraph
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !lines[i].startsWith("> ") &&
      !/^(\*{3,}|-{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: "p", text: pLines.join("\n") });
  }

  return blocks;
}

export function Markdown({
  content,
  className = "",
}: {
  content: string;
  className?: string;
}) {
  if (!content) return null;
  const blocks = parseBlocks(content);

  return (
    <div className={`markdown-body ${className}`}>
      {blocks.map((block, index) => {
        const key = `b-${index}`;
        switch (block.type) {
          case "p":
            return <p key={key}>{renderInline(block.text, key)}</p>;
          case "ul":
            return (
              <ul key={key}>
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-${itemIdx}`}>
                    {renderInline(item, `${key}-${itemIdx}`)}
                  </li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={key}>
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-${itemIdx}`}>
                    {renderInline(item, `${key}-${itemIdx}`)}
                  </li>
                ))}
              </ol>
            );
          case "heading": {
            if (block.level === 1)
              return <h2 key={key}>{renderInline(block.text, key)}</h2>;
            if (block.level === 2)
              return <h3 key={key}>{renderInline(block.text, key)}</h3>;
            if (block.level === 3)
              return <h4 key={key}>{renderInline(block.text, key)}</h4>;
            return <h5 key={key}>{renderInline(block.text, key)}</h5>;
          }
          case "code":
            return (
              <pre key={key}>
                <code>{block.code}</code>
              </pre>
            );
          case "blockquote":
            return (
              <blockquote key={key}>
                {renderInline(block.text, key)}
              </blockquote>
            );
          case "hr":
            return <hr key={key} />;
          default:
            return null;
        }
      })}
    </div>
  );
}

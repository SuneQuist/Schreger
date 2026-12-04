export interface TheorySection {
  title: string;
  paragraphs: string[];
}

export interface TheoryTopic {
  id: string;
  title: string;
  sections: TheorySection[];
  related: string[];
}

// Our local reference uses only headings and paragraphs. Rendering text rather
// than HTML keeps the guide simple and avoids a Markdown runtime dependency.
export function parseTheory(id: string, text: string, related: string[]): TheoryTopic {
  const lines = text.trim().split(/\r?\n/);
  const heading = lines.shift();

  if (!heading?.startsWith('# '))
    throw Error(`Missing theory title: ${id}`);

  const sections: TheorySection[] = [];
  let current: TheorySection | undefined;
  let paragraph: string[] = [];

  function finishParagraph() {
    if (paragraph.length && current)
      current.paragraphs.push(paragraph.join('\n'));

    paragraph = [];
  }

  for (const raw of lines) {
    const line = raw.trim();

    if (!line) {
      finishParagraph();
    } else if (line.startsWith('## ')) {
      finishParagraph();
      current = { title: line.slice(3), paragraphs: [] };
      sections.push(current);
    } else if (current) {
      paragraph.push(line);
    }
  }

  finishParagraph();

  return { id, title: heading.slice(2), sections, related: [...related] };
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/♯/g, '#').replace(/♭/g, 'b').normalize('NFKD').replace(/\p{M}/gu, '');
}

export function searchTheory(topics: readonly TheoryTopic[], query: string): TheoryTopic[] {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);

  return topics.filter(topic => {
    const text = normalize([topic.title, ...topic.sections.flatMap(section => [section.title, ...section.paragraphs])].join(' '));

    return terms.every(term => text.includes(term));
  });
}

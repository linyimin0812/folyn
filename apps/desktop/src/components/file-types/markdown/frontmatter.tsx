/** Parse YAML frontmatter from markdown content */
export interface FrontmatterMeta {
  name?: string;
  description?: string;
  [key: string]: string | undefined;
}

export function parseFrontmatter(content: string): { meta: FrontmatterMeta | null; body: string; frontmatterLineCount: number } {
  const frontmatterRegex = /^---\s*\n([\s\S]*?)\n---\s*\n?/;
  const match = content.match(frontmatterRegex);
  if (!match) return { meta: null, body: content, frontmatterLineCount: 0 };

  const yamlBlock = match[1];
  const meta: FrontmatterMeta = {};
  let currentKey = '';
  let currentValue = '';

  for (const line of yamlBlock.split('\n')) {
    const keyValueMatch = line.match(/^(\w[\w-]*)\s*:\s*(.*)/);
    if (keyValueMatch) {
      if (currentKey) {
        meta[currentKey] = currentValue.trim();
      }
      currentKey = keyValueMatch[1];
      currentValue = keyValueMatch[2];
    } else if (currentKey && (line.startsWith('  ') || line.startsWith('\t'))) {
      currentValue += ' ' + line.trim();
    }
  }
  if (currentKey) {
    meta[currentKey] = currentValue.trim();
  }

  // ponytail: count newlines in the frontmatter match (incl. closing --- line) so
  // rehypeSourceLine can offset anchor source lines to match editor content lines.
  const frontmatterLineCount = (match[0].match(/\n/g) ?? []).length;

  return { meta: Object.keys(meta).length > 0 ? meta : null, body: content.slice(match[0].length), frontmatterLineCount };
}

// ponytail: skill = the two required skill-file frontmatter keys; only that
// case gets the SKILL badge. Plain frontmatter still renders the meta card.
const isSkillMeta = (meta: FrontmatterMeta) => Boolean(meta.name && meta.description);

/** Strip the YAML quoting the parser preserved (`"x"`, `'x'`). */
function unquote(value: string): string {
  return value.trim().replace(/^["'](.*)["']$/s, '$1');
}

/** Render one value: inline arrays become chips, everything else plain text. */
function MetaValue({ value }: { value: string }) {
  const raw = unquote(value);
  const array = raw.match(/^\[(.*)\]$/s);
  if (array) {
    const items = array[1].split(',').map((item) => unquote(item)).filter(Boolean);
    if (items.length > 0) {
      return (
        <span className="skill-meta-array">
          {items.map((item) => <code key={item}>{item}</code>)}
        </span>
      );
    }
  }
  return <>{raw}</>;
}

/** Render frontmatter meta as a document info panel: a quiet definition list,
 *  not a promo card. The name doubles as the panel title; description (when
 *  present) becomes the lede; the remaining keys line up as key/value rows. */
export function SkillMetaCard({ meta }: { meta: FrontmatterMeta }) {
  const name = meta.name ? unquote(meta.name) : '';
  const description = meta.description ? unquote(meta.description) : '';
  const fields = Object.entries(meta).filter(([key]) => key !== 'name' && key !== 'description');
  return (
    <div className="skill-meta-card">
      {(name || description) && (
        <div className="skill-meta-head">
          {isSkillMeta(meta) && <span className="skill-meta-badge">SKILL</span>}
          {name && <span className="skill-meta-name">{name}</span>}
        </div>
      )}
      {description && <p className="skill-meta-description">{description}</p>}
      {fields.length > 0 && (
        <dl className="skill-meta-fields">
          {fields.map(([key, value]) => (
            <div className="skill-meta-field" key={key}>
              <dt className="skill-meta-key">{key}</dt>
              <dd className="skill-meta-value"><MetaValue value={value ?? ''} /></dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

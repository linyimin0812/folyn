// useDragDrop tests — external-origin drag dispatch + drop-target scoping.
//
// The hook is driven directly: `renderHook` mounts it, the returned
// mousedown handlers are invoked with plain event objects (the hook reads
// only button/clientX/clientY/target), and the document-level
// mousemove/mouseup/blur listeners are driven by dispatching real events
// wrapped in act() so the dragOverDir/suppressHover state updates flush.
//
// jsdom does NOT implement document.elementFromPoint — the hook's drop
// detection input — so it is stubbed per test with a function that maps
// coordinates to elements of a small mock DOM:
//   .sb-body.sb-vault-tree (vault tree container)
//     └─ [data-dirpath="docs"]  ← vault folder row (drop target)
//   [data-dirpath="/ext/folder"]  ← external row, OUTSIDE the vault tree
//                                   (must NOT be a drop target — the
//                                   mis-target trap)
//   .sb-body (no marker)  ← a NON-vault sb-body reuser (SessionsPanel /
//                            EvidenceViewer share the class for scrollbar
//                            styling) — must NOT be a drop target either

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDragDrop } from './useDragDrop';

// ── Mock DOM ──
let sbBody: HTMLDivElement;
let folderRow: HTMLDivElement;
let externalRow: HTMLDivElement;
let otherSbBody: HTMLDivElement;

function buildDom() {
  sbBody = document.createElement('div');
  sbBody.className = 'sb-body sb-vault-tree';

  folderRow = document.createElement('div');
  folderRow.setAttribute('data-dirpath', 'docs');
  sbBody.appendChild(folderRow);

  externalRow = document.createElement('div');
  externalRow.setAttribute('data-dirpath', '/ext/folder');

  // A `.sb-body` WITHOUT the vault-tree marker (what SessionsPanel /
  // EvidenceViewer render) — outside the vault tree, must not be a target.
  otherSbBody = document.createElement('div');
  otherSbBody.className = 'sb-body';

  document.body.append(sbBody, externalRow, otherSbBody);
}

/** Stub elementFromPoint: x < 100 → vault folder row, 100..200 → sb-body
 *  itself (tree root blank area), 200..300 → the NON-vault `.sb-body`,
 *  else → external row. */
function stubElementFromPoint() {
  document.elementFromPoint = vi.fn((x: number, _y: number) => {
    if (x < 100) return folderRow;
    if (x < 200) return sbBody;
    if (x < 300) return otherSbBody;
    return externalRow;
  });
}

const findGhost = () =>
  Array.from(document.body.children).find(
    (el) => (el as HTMLElement).style.zIndex === '99999',
  ) ?? null;

/** The hook only reads button/clientX/clientY/target off the mousedown event. */
function mouseEvent(overrides: Partial<{ button: number; clientX: number; clientY: number; target: Element }>) {
  return {
    button: 0,
    clientX: 10,
    clientY: 10,
    target: folderRow,
    ...overrides,
  } as unknown as React.MouseEvent;
}

function moveMouse(x: number, y = 10) {
  act(() => {
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
  });
}

function mouseUp() {
  act(() => {
    document.dispatchEvent(new MouseEvent('mouseup'));
  });
}

function windowBlur() {
  act(() => {
    window.dispatchEvent(new Event('blur'));
  });
}

function setup(opts?: { selectedPaths?: string[] }) {
  const moveFiles = vi.fn(async () => {});
  const importToDir = vi.fn(async () => {});
  const dragOutFiles = vi.fn();
  const onSelectionClear = vi.fn();
  const utils = renderHook(() =>
    useDragDrop({
      selectedPaths: new Set(opts?.selectedPaths ?? ['vault/a.md']),
      moveFiles,
      importToDir,
      dragOutFiles,
      onSelectionClear,
    }),
  );
  return { moveFiles, importToDir, dragOutFiles, onSelectionClear, ...utils };
}

beforeEach(() => {
  buildDom();
  stubElementFromPoint();
});

afterEach(() => {
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  document.body.innerHTML = '';
});

describe('useDragDrop — external-origin drags', () => {
  it('mousedown → move beyond threshold → mouseup on a vault folder row calls importToDir with that dir', () => {
    const { importToDir, moveFiles, result } = setup();

    act(() => {
      result.current.handleExternalMouseDown(mouseEvent({ target: externalRow }), '/ext/a.md');
    });
    // Below the 5px threshold: no ghost yet.
    moveMouse(12);
    expect(findGhost()).toBeNull();
    // Beyond the threshold over the vault folder row (x < 100): ghost + highlight.
    moveMouse(50);
    expect(findGhost()).toBeTruthy();
    expect(findGhost()!.textContent).toBe('a.md'); // leafName of the single path
    expect(result.current.dragOverDir).toBe('docs');
    mouseUp();

    expect(importToDir).toHaveBeenCalledTimes(1);
    expect(importToDir).toHaveBeenCalledWith(['/ext/a.md'], 'docs');
    expect(moveFiles).not.toHaveBeenCalled();
    // Ghost gone, highlight cleared.
    expect(findGhost()).toBeNull();
    expect(result.current.dragOverDir).toBeNull();
  });

  it('drop on the tree-root blank area (sb-body, no dirpath) imports to root', () => {
    const { importToDir, result } = setup();

    act(() => {
      result.current.handleExternalMouseDown(mouseEvent({ target: externalRow }), '/ext/a.md');
    });
    moveMouse(150); // elementFromPoint → sbBody itself, no [data-dirpath] hit
    expect(result.current.dragOverDir).toBe('');
    mouseUp();

    expect(importToDir).toHaveBeenCalledWith(['/ext/a.md'], '');
  });

  it('drop on an external row (data-dirpath outside the vault tree) is a no-op — no target', () => {
    const { importToDir, moveFiles, result } = setup();

    act(() => {
      result.current.handleExternalMouseDown(mouseEvent({ target: externalRow }), '/ext/a.md');
    });
    moveMouse(300); // elementFromPoint → externalRow (has data-dirpath, but outside the vault tree)
    expect(result.current.dragOverDir).toBeNull(); // no highlight while hovering it
    mouseUp();

    expect(importToDir).not.toHaveBeenCalled();
    expect(moveFiles).not.toHaveBeenCalled();
    expect(findGhost()).toBeNull(); // ghost cleaned up, drop cancelled
  });

  it('a NON-vault `.sb-body` (SessionsPanel/EvidenceViewer reuse the class) is NOT a target — drop is a no-op', () => {
    const { importToDir, moveFiles, result } = setup();

    act(() => {
      result.current.handleExternalMouseDown(mouseEvent({ target: externalRow }), '/ext/a.md');
    });
    moveMouse(250); // elementFromPoint → otherSbBody (.sb-body WITHOUT sb-vault-tree)
    expect(result.current.dragOverDir).toBeNull(); // would be '' if the scoping keyed on .sb-body alone
    mouseUp();

    expect(importToDir).not.toHaveBeenCalled();
    expect(moveFiles).not.toHaveBeenCalled();
    expect(findGhost()).toBeNull();
  });

  it('mousedown on an interactive element (the × button) never starts a drag', () => {
    const { importToDir, result } = setup();
    const btn = document.createElement('button');
    externalRow.appendChild(btn);

    act(() => {
      result.current.handleExternalMouseDown(mouseEvent({ target: btn }), '/ext/a.md');
    });
    moveMouse(50);
    mouseUp();

    expect(findGhost()).toBeNull();
    expect(importToDir).not.toHaveBeenCalled();
  });

  it('window blur mid-drag removes the ghost (webkit swallows mouseup outside)', () => {
    const { importToDir, result } = setup();

    act(() => {
      result.current.handleExternalMouseDown(mouseEvent({ target: externalRow }), '/ext/a.md');
    });
    moveMouse(50);
    expect(findGhost()).toBeTruthy();
    windowBlur();

    expect(findGhost()).toBeNull();
    expect(result.current.dragOverDir).toBeNull();
    expect(importToDir).not.toHaveBeenCalled();
  });
});

describe('useDragDrop — vault-origin drags (regression guard)', () => {
  it('vault drag onto a folder row still calls moveFiles, not importToDir', () => {
    const { importToDir, moveFiles, result } = setup({ selectedPaths: ['vault/a.md', 'vault/b.md'] });

    act(() => {
      result.current.handleItemMouseDown(mouseEvent({ target: folderRow }), 'vault/a.md');
    });
    moveMouse(50);
    expect(result.current.dragOverDir).toBe('docs');
    mouseUp();

    expect(moveFiles).toHaveBeenCalledWith(['vault/a.md', 'vault/b.md'], 'docs');
    expect(importToDir).not.toHaveBeenCalled();
  });

  it('vault drag hovering an external row sets NO target (mis-target fix) — mouseup is a no-op', () => {
    const { moveFiles, result } = setup();

    act(() => {
      result.current.handleItemMouseDown(mouseEvent({ target: folderRow }), 'vault/a.md');
    });
    moveMouse(300); // over the external row — previously matched its data-dirpath
    expect(result.current.dragOverDir).toBeNull();
    mouseUp();

    expect(moveFiles).not.toHaveBeenCalled();
    expect(findGhost()).toBeNull();
  });

  it('a plain click (< 5px) never activates the drag nor moves anything', () => {
    const { moveFiles, dragOutFiles, result } = setup();

    act(() => {
      result.current.handleItemMouseDown(mouseEvent({ target: folderRow }), 'vault/a.md');
    });
    moveMouse(11); // 1px away — under threshold
    mouseUp();

    expect(moveFiles).not.toHaveBeenCalled();
    expect(dragOutFiles).not.toHaveBeenCalled();
    expect(findGhost()).toBeNull();
  });
});

describe('useDragDrop — dragging out of the window', () => {
  it('vault drag leaving the window starts a native drag with the selected paths', () => {
    const { moveFiles, dragOutFiles, result } = setup({
      selectedPaths: ['notes/a.md', 'notes/b.md'],
    });

    act(() => {
      result.current.handleItemMouseDown(mouseEvent({ target: folderRow }), 'notes/a.md');
    });
    moveMouse(50);
    expect(findGhost()).toBeTruthy();
    expect(result.current.dragOverDir).toBe('docs');

    moveMouse(window.innerWidth + 20);

    expect(dragOutFiles).toHaveBeenCalledTimes(1);
    expect(dragOutFiles).toHaveBeenCalledWith(['notes/a.md', 'notes/b.md'], 'vault');
    expect(findGhost()).toBeNull();
    expect(result.current.dragOverDir).toBeNull();

    // Once the OS drag has taken over, releasing the button must not run an
    // in-window move.
    mouseUp();
    expect(moveFiles).not.toHaveBeenCalled();
  });

  it('external drag leaving the window starts a native drag with the external path', () => {
    const { importToDir, dragOutFiles, result } = setup();

    act(() => {
      result.current.handleExternalMouseDown(mouseEvent({ target: externalRow }), '/ext/report.pdf');
    });
    moveMouse(window.innerWidth + 20);

    expect(dragOutFiles).toHaveBeenCalledWith(['/ext/report.pdf'], 'external');
    expect(importToDir).not.toHaveBeenCalled();
    expect(findGhost()).toBeNull();
    expect(result.current.dragOverDir).toBeNull();
  });

  it('leaving the window immediately after mousedown (no in-window ghost yet) still starts a native drag', () => {
    const { dragOutFiles, result } = setup();

    act(() => {
      result.current.handleItemMouseDown(mouseEvent({ target: folderRow }), 'notes/a.md');
    });
    moveMouse(window.innerWidth + 20);

    expect(dragOutFiles).toHaveBeenCalledWith(['notes/a.md'], 'vault');
    expect(findGhost()).toBeNull();
  });

  it('moving back into the window after the handoff does not resume an in-window drop', () => {
    const { moveFiles, dragOutFiles, result } = setup();

    act(() => {
      result.current.handleItemMouseDown(mouseEvent({ target: folderRow }), 'notes/a.md');
    });
    moveMouse(window.innerWidth + 20);
    moveMouse(50); // back over the docs folder
    expect(result.current.dragOverDir).toBeNull();
    mouseUp();

    expect(dragOutFiles).toHaveBeenCalledTimes(1);
    expect(moveFiles).not.toHaveBeenCalled();
    expect(findGhost()).toBeNull();
  });
});

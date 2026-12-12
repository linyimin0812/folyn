import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { OutlineSidebar } from './OutlineSidebar';

// jsdom has no layout engine; the outline's visibility probe and scroll-spy
// both read geometry, so give every element a laid-out rect.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() { /* no-op */ };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useEditorViewStateStore.getState().setOutlineVisible(false);
});

const CONTENT = '# Title\n\n## Section\n\n### Item';

it('widens the left outline when its right edge is dragged right', () => {
  useEditorViewStateStore.getState().setOutlineVisible(true);
  const panelRef = createRef<HTMLDivElement>();
  render(
    <OutlineSidebar
      panelRef={panelRef}
      content="# Heading"
      previewBodyRef={createRef<HTMLDivElement>()}
      minAreaWidth={0}
      onHeadingClick={vi.fn()}
    />,
  );
  const panel = panelRef.current!;
  const handle = panel.firstElementChild!;
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 0, 300, 600));

  fireEvent.mouseDown(handle, { clientX: 378, button: 0 });
  fireEvent.mouseMove(document, { clientX: 428 });
  expect(panel.style.width).toBe('350px');
  fireEvent.mouseMove(document, { clientX: 328 });
  expect(panel.style.width).toBe('250px');
  fireEvent.mouseUp(document);

  act(() => useEditorViewStateStore.getState().setOutlineVisible(false));
  expect(panel.style.width).toBe('0px');
  act(() => useEditorViewStateStore.getState().setOutlineVisible(true));
  expect(panel.style.width).toBe('250px');
});

it('renders headings as one tab stop and walks them with the keyboard', () => {
  useEditorViewStateStore.getState().setOutlineVisible(true);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 300, 20),
  );
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
    return (this.getAttribute('data-source-line') ? [this.getBoundingClientRect()] : []) as unknown as DOMRectList;
  });

  const previewBodyRef = createRef<HTMLDivElement>();
  const onHeadingClick = vi.fn();
  render(
    <>
      <div ref={previewBodyRef}>
        <h1 data-source-line="1">Title</h1>
        <h2 data-source-line="3">Section</h2>
        <h3 data-source-line="5">Item</h3>
      </div>
      <OutlineSidebar
        panelRef={createRef<HTMLDivElement>()}
        content={CONTENT}
        previewBodyRef={previewBodyRef}
        minAreaWidth={0}
        onHeadingClick={onHeadingClick}
      />
    </>,
  );

  expect(screen.getByRole('navigation', { name: '大纲导航' })).toBeTruthy();
  const title = screen.getByRole('button', { name: 'Title' });
  const section = screen.getByRole('button', { name: 'Section' });
  const item = screen.getByRole('button', { name: 'Item' });

  // Scroll-spy lands on the last heading above the read line; only that row
  // is tabbable and only that row is announced as the current location.
  expect(item.getAttribute('aria-current')).toBe('location');
  expect(item.tabIndex).toBe(0);
  expect(title.tabIndex).toBe(-1);

  item.focus();
  fireEvent.keyDown(item, { key: 'ArrowUp' });
  expect(document.activeElement).toBe(section);
  fireEvent.keyDown(section, { key: 'ArrowUp' });
  expect(document.activeElement).toBe(title);
  fireEvent.keyDown(title, { key: 'ArrowUp' });
  expect(document.activeElement).toBe(title);
  fireEvent.keyDown(title, { key: 'End' });
  expect(document.activeElement).toBe(item);
  fireEvent.keyDown(item, { key: 'Home' });
  expect(document.activeElement).toBe(title);

  fireEvent.click(item);
  expect(onHeadingClick).toHaveBeenCalledWith(5);
});

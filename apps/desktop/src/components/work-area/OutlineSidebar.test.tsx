import { createRef } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { OutlineSidebar } from './OutlineSidebar';

afterEach(() => {
  cleanup();
  useEditorViewStateStore.getState().setOutlineVisible(false);
});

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

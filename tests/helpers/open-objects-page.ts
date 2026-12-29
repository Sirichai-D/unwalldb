import { act, fireEvent, screen } from '@testing-library/react';

/** Connects a profile and opens the Objects page of one of its databases, from the sidebar */
export async function openObjectsPage(profileId: string, database: string): Promise<void> {
  for (const row of [`sidebar-conn-${profileId}`, `sidebar-db-${profileId}-${database}`]) {
    await act(async () => void fireEvent.doubleClick(await screen.findByTestId(row)));
  }
}

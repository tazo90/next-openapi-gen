async function enqueueJob(): Promise<void> {}

export async function POST() {
  await enqueueJob();
}

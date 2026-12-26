import { initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { getStorage } from "firebase-admin/storage"
import { logger } from "firebase-functions"
import { onSchedule } from "firebase-functions/v2/scheduler"
import { sweepChatFiles } from "./sweep.js"

initializeApp()

export const sweepOrphanedChatFiles = onSchedule({ schedule: "every day 03:00", timeoutSeconds: 1800 }, async () => {
  const deleted = await sweepChatFiles(getStorage().bucket(), getFirestore())
  logger.info(`Deleted ${deleted} chat files that no message points to`)
})

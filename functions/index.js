import { initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import { getStorage } from "firebase-admin/storage"
import { logger } from "firebase-functions"
import { onSchedule } from "firebase-functions/v2/scheduler"
import { sweepChatFiles, sweepPostFiles } from "./sweep.js"

initializeApp()

export const sweepOrphanedChatFiles = onSchedule({ schedule: "every day 03:00", timeoutSeconds: 1800 }, async () => {
  const deleted = await sweepChatFiles(getStorage().bucket(), getFirestore())
  logger.info(`Deleted ${deleted} chat files that no message points to`)
})

export const sweepOrphanedPostFiles = onSchedule({ schedule: "every day 03:30", timeoutSeconds: 1800 }, async () => {
  const deleted = await sweepPostFiles(getStorage().bucket(), getFirestore())
  logger.info(`Deleted ${deleted} post files whose post doesn't exist`)
})

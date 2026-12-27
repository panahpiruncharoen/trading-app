import type { Route } from "./+types/home";
import { NavLink } from "react-router";
import { useContext, useState } from "react";
import { redirect, Form } from "react-router";
import { auth } from "~/lib/firebase"
import { UserContext } from "~/lib/context"
import { LogoutButton } from "~/components/logout-button"
import { DonationDialog, DonationList, useDonationSections } from "~/components/donations"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "~/components/ui/card"

export async function clientLoader() {
  await auth.authStateReady()
  const user = auth.currentUser
  if(!user) {
    return redirect("/login")
  }

  
}

export function meta({}: Route.MetaArgs) {
  return [
    { title: "New React Router App" },
    { name: "description", content: "Welcome to React Router!" },
  ];
}

function Donations({uid}: {uid: string}) {
  const [donationId, setDonationId] = useState<string | null>(null)
  const { history } = useDonationSections(uid)
  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>History</CardTitle>
        <CardDescription>Cancelled and completed offers, and offers that closed more than 3 days ago.</CardDescription>
      </CardHeader>
      <CardContent>
        <DonationList uid={uid} donations={history} onOpen={setDonationId} empty={
          <p className="text-sm text-muted-foreground">No past offers yet.</p>
        } />
      </CardContent>
      <DonationDialog donationId={donationId} onOpenChange={(open) => !open && setDonationId(null)} />
    </Card>
  )
}

export default function History() {
  const { user } = useContext(UserContext)
  return <>
    <div id="top-bar" className="flex gap-5 me-5 mt-3 justify-end">
      <NavLink to="/">home</NavLink>
      <NavLink to="/exchanges">exchanges</NavLink>
      <NavLink to="/chat">chat</NavLink>
      <NavLink to="/history" className="text-red-500">history</NavLink>
      <NavLink to="/profile">profile</NavLink>
      <NavLink to="/settings">settings</NavLink>
      <LogoutButton />
    </div>
    {user && (
      <div className="flex justify-center px-4 mt-6">
        <Donations uid={user.uid} />
      </div>
    )}
  </>
}


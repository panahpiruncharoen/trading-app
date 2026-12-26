import type { Route } from "./+types/home";
import { NavLink, useNavigate } from "react-router";
import { useContext, useState } from "react";
import { redirect, Form } from "react-router";
import { auth } from "~/lib/firebase"
import { UserContext } from "~/lib/context"
import { LogoutButton } from "~/components/logout-button"
import { DonationDialog, DonationList, useDonationSections } from "~/components/donations"
import { Button } from "~/components/ui/button"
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
  const { current, section } = useDonationSections(uid)
  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>Offers</CardTitle>
        <CardDescription>Gifts you're giving or receiving. Rejected and inactive ones are marked inactive and move to History after 3 days; cancelled and completed ones go there straight away.</CardDescription>
      </CardHeader>
      <CardContent>
        <DonationList uid={uid} donations={current} section={section} onOpen={setDonationId} empty={
          <p className="text-sm text-muted-foreground">No offers. Press Gift on a request post to offer its items.</p>
        } />
      </CardContent>
      <DonationDialog donationId={donationId} onOpenChange={(open) => !open && setDonationId(null)} />
    </Card>
  )
}

export default function Exchanges() {
  const navigate = useNavigate()
  const { user } = useContext(UserContext)
  return <>
    <div id="top-bar" className="flex gap-5 me-5 mt-3 justify-end">
      <NavLink to="/">home</NavLink>
      <NavLink to="/exchanges" className="text-red-500">exchanges</NavLink>
      <NavLink to="/chat">chat</NavLink>
      <NavLink to="/history">history</NavLink>
      <NavLink to="/profile">profile</NavLink>
      <NavLink to="/settings">settings</NavLink>
      <LogoutButton />
    </div>
    <div className="flex justify-end me-5 mt-3">
      <Button type="button" onClick={() => navigate("/post")}>Post</Button>
    </div>
    {user && (
      <div className="flex justify-center px-4 mt-6">
        <Donations uid={user.uid} />
      </div>
    )}
  </>
}



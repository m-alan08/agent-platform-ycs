'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useIdentity } from '@/lib/identity';

/** Whoever is signed out sees the sign-in here, as at every address (`SignedIn` in the shell). */
export default function SignInPage() {
  const { session } = useIdentity();
  const router = useRouter();
  useEffect(() => {
    if (session) router.replace('/');
  }, [session, router]);
  return null;
}

import { lazy, Suspense, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, formatUserError, googleProvider } from '@/src/lib/firebase';
import { joinRoom, upsertUserProfile } from '@/src/lib/quizService';
import type { AppView } from '@/src/types';
import { ErrorBoundary } from '@/src/components/ErrorBoundary';
import { Header } from '@/src/components/Header';
import { LandingView } from '@/src/components/LandingView';

const HostDashboard = lazy(() =>
  import('@/src/components/HostDashboard').then((m) => ({ default: m.HostDashboard })),
);
const HostRoomView = lazy(() =>
  import('@/src/components/HostRoomView').then((m) => ({ default: m.HostRoomView })),
);
const ContestantRoomView = lazy(() =>
  import('@/src/components/ContestantRoomView').then((m) => ({ default: m.ContestantRoomView })),
);

function RouteFallback() {
  return (
    <main className="max-w-5xl mx-auto px-5 sm:px-8 py-16 text-center">
      <p className="text-sm text-[#475569]">Loading...</p>
    </main>
  );
}

function QuizzerApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [view, setView] = useState<AppView>({ name: 'landing' });

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        void upsertUserProfile(nextUser).catch((err) => {
          console.error('Profile sync warning:', err);
        });
      }
    });
    return unsub;
  }, []);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user') return;
      if (code === 'auth/popup-blocked') {
        setAuthError('Popup blocked. Allow popups and try again.');
        return;
      }
      setAuthError(formatUserError(err, 'Unable to sign in.'));
    }
  };

  const handleSignOut = async () => {
    try {
      await signOut(auth);
      setView({ name: 'landing' });
    } catch (err) {
      console.error('Sign out error:', err);
    }
  };

  const handleJoinRoom = async (roomCode: string, displayName: string) => {
    if (!user) {
      throw new Error('Sign in with Google first.');
    }
    const { room, role } = await joinRoom(roomCode, user.uid, displayName);
    if (role === 'host') {
      setView({ name: 'host-room', roomCode: room.code });
    } else {
      setView({ name: 'player-room', roomCode: room.code });
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      <Header
        user={user}
        view={view}
        authLoading={!authReady}
        onNavigate={setView}
        onSignIn={() => void handleSignIn()}
        onSignOut={() => void handleSignOut()}
      />

      {view.name === 'host-dashboard' && user ? (
        <Suspense fallback={<RouteFallback />}>
          <HostDashboard
            user={user}
            onOpenRoom={(roomCode) => setView({ name: 'host-room', roomCode })}
          />
        </Suspense>
      ) : view.name === 'host-room' && user ? (
        <Suspense fallback={<RouteFallback />}>
          <HostRoomView
            user={user}
            roomCode={view.roomCode}
            onBack={() => setView({ name: 'host-dashboard' })}
            onOpenRoom={(roomCode) => setView({ name: 'host-room', roomCode })}
          />
        </Suspense>
      ) : view.name === 'player-room' && user ? (
        <Suspense fallback={<RouteFallback />}>
          <ContestantRoomView
            user={user}
            roomCode={view.roomCode}
            onExit={() => setView({ name: 'landing' })}
          />
        </Suspense>
      ) : (
        <LandingView
          user={user}
          authLoading={!authReady}
          authError={authError}
          onSignIn={() => void handleSignIn()}
          onJoinRoom={handleJoinRoom}
          onOpenHostDashboard={() => setView({ name: 'host-dashboard' })}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <QuizzerApp />
    </ErrorBoundary>
  );
}

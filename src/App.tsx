import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Search,
  SlidersHorizontal,
  Heart,
  ArrowLeftRight,
  RotateCcw,
  Check,
  Bell,
  Menu,
  X,
  ArrowRight,
  LogOut,
  User,
  Sparkles,
  Edit3,
  Trash2,
  CheckCircle2,
  XCircle,
  Info,
  Clock,
  Home,
  LayoutDashboard,
  LogIn,
} from 'lucide-react';
import {
  onAuthStateChanged,
  signInWithPopup,
  getAdditionalUserInfo,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocFromServer,
  updateDoc,
  deleteDoc,
  writeBatch,
  onSnapshot,
  getDocs,
  getDocsFromServer,
  query,
  where,
  limit,
} from 'firebase/firestore';

import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  UserProfile,
  UserRole,
  DEMO_ROLE_EMAILS,
  PropertyItem,
  VisitItem,
  VisitStatus,
  InquiryItem,
  ChatMessage,
  OperationItem,
  CounterOfferItem,
  ContractItem,
  OperationTypeChoice,
  DealStatus,
  ClaimItem,
  ClaimMessage,
  ClaimStatusHistoryItem,
  ClaimTargetType,
  ClaimStatus,
  CategoryConfigItem,
  AvailabilityStatus,
  PublicationStatus,
  NotificationItem,
  ToastMessage,
  AISmartSearchResponse,
  SCHEMA_LIMITS,
  sanitizeId,
  truncateText,
} from './types';
import {
  HERO_IMAGE,
  INITIAL_CATEGORIES,
  INITIAL_INQUIRIES,
  INITIAL_NOTIFICATIONS,
  INITIAL_OPERATIONS,
  INITIAL_PROPERTIES,
  INITIAL_USERS,
  INITIAL_VISITS,
  resolvePropertyImages,
} from './data/initialData';
import { PropertyDetailModal } from './components/PropertyDetailModal';
import { ComparatorView } from './components/ComparatorView';
import { AuthProfileModal, AuthModalMode } from './components/AuthProfileModal';
import { PropertyFormModal } from './components/PropertyFormModal';
import { AIChatAssistant } from './components/AIChatAssistant';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import {
  RoleWorkspaceView,
  WorkspaceSubView,
  isAgentConfirmedOnProperty,
} from './components/RoleWorkspaceView';
import {
  canUserEditProperty,
  isUserOwnerOfProperty,
  isUserAssignedAgentOfProperty,
  getMinVisitDate,
  isPropertyConcretada,
  isPropertySoldConcretada,
} from './utils/propertyPermissions';
import {
  buildFlexibleSmartSearch,
  normalizeSearchText,
} from './utils/smartSearchEngine';

type MainSection = 'catalogo' | 'buscador_ia' | 'comparador' | 'panel_rol';

const AI_PROMPT_SUGGESTIONS = [
  'Busco una casa de 3 habitaciones, con pileta, cerca de Quilmes y con un presupuesto máximo de $200.000.',
  'Busco alquilar un departamento luminoso de 3 o 4 ambientes en Palermo o Belgrano con balcón terraza y seguridad 24h, hasta USD 2500.',
  'Quiero comprar una casa minimalista en San Isidro con piscina climatizada, jardín privado y cochera cubierta.',
  'Busco un PH tranquilo con patio propio y parrilla en Colegiales hasta USD 310.000.',
];

function getDefaultSubViewForRole(role: UserRole): WorkspaceSubView {
  switch (role) {
    case 'cliente':
      return 'cliente_favoritos';
    case 'propietario':
      return 'propietario_inmuebles';
    case 'agente':
      return 'agente_cartera';
    case 'administrador':
      return 'admin_dashboard';
  }
}

function getCachedUsers(): UserProfile[] {
  try {
    const raw = localStorage.getItem('clavehogar_users_v2');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const map = new Map<string, UserProfile>();
        for (const u of parsed) {
          if (u.uid) map.set(u.uid, u);
          if (u.email) map.set(u.email.toLowerCase(), u);
        }
        for (const init of INITIAL_USERS) {
          if (!map.has(init.uid) && !map.has(init.email.toLowerCase())) {
            map.set(init.uid, init);
          }
        }
        const seen = new Set<string>();
        const list: UserProfile[] = [];
        map.forEach((u) => {
          if (u.uid && !seen.has(u.uid)) {
            seen.add(u.uid);
            list.push(u);
          }
        });
        return list.length > 0 ? list : INITIAL_USERS;
      }
    }
  } catch {
    // ignore
  }
  return INITIAL_USERS;
}

function saveCachedUsers(userList: UserProfile[]) {
  try {
    localStorage.setItem('clavehogar_users_v2', JSON.stringify(userList));
  } catch {
    // ignore
  }
}

function getCachedProperties(): PropertyItem[] {
  try {
    const raw = localStorage.getItem('clavehogar_properties_cache_v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((p: PropertyItem) => ({
          ...p,
          images: resolvePropertyImages(p.images, p.id),
        }));
      }
    }
  } catch {
    // ignore
  }
  return INITIAL_PROPERTIES;
}

function saveCachedProperties(propList: PropertyItem[]) {
  try {
    localStorage.setItem('clavehogar_properties_cache_v1', JSON.stringify(propList));
  } catch {
    // ignore
  }
}

const COMPARE_GUEST_STORAGE_KEY = 'clavehogar_compared_guest';
const COMPARE_USER_CACHE_PREFIX = 'clavehogar_compared_user_';

function loadLocalComparedIds(storageKey: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
    ).slice(0, 4);
  } catch {
    return [];
  }
}

export default function App() {
  const [activeSection, setActiveSection] = useState<MainSection>('catalogo');
  const [activeSubView, setActiveSubView] = useState<WorkspaceSubView>('cliente_favoritos');
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);

  // Hamburger Side Drawer state
  const [isSideMenuOpen, setIsSideMenuOpen] = useState(false);

  // Auth & User state
  const [users, setUsers] = useState<UserProfile[]>(() => getCachedUsers());
  const usersRef = useRef<UserProfile[]>(INITIAL_USERS);
  useEffect(() => {
    usersRef.current = users;
  }, [users]);

  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => {
    try {
      const saved = localStorage.getItem('clavehogar_active_session');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && (parsed.email || parsed.uid)) {
          return parsed as UserProfile;
        }
      }
    } catch {}
    return null;
  });
  const currentUserRef = useRef<UserProfile | null>(currentUser);
  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);
  const isDemoSessionRef = useRef<boolean>(
    Boolean(typeof window !== 'undefined' && localStorage.getItem('clavehogar_active_session'))
  );
  const authFlowInProgressRef = useRef<'login' | 'register' | null>(null);

  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('login');
  const [showNotifDropdown, setShowNotifDropdown] = useState(false);

  // Core Entities state (synced with Firestore)
  const [properties, setProperties] = useState<PropertyItem[]>(() => getCachedProperties());
  const [allFavorites, setAllFavorites] = useState<{ userId: string; propertyId: string }[]>([]);
  const [guestComparedIds, setGuestComparedIds] = useState<string[]>(() =>
    loadLocalComparedIds(COMPARE_GUEST_STORAGE_KEY)
  );
  const [userComparedIds, setUserComparedIds] = useState<string[]>([]);
  const [visits, setVisits] = useState<VisitItem[]>(INITIAL_VISITS);
  const [inquiries, setInquiries] = useState<InquiryItem[]>(INITIAL_INQUIRIES);
  const [operations, setOperations] = useState<OperationItem[]>(INITIAL_OPERATIONS);
  const [claims, setClaims] = useState<ClaimItem[]>([]);
  const [categories, setCategories] = useState<CategoryConfigItem[]>(INITIAL_CATEGORIES);
  const [notifications, setNotifications] = useState<NotificationItem[]>(INITIAL_NOTIFICATIONS);
  const [contracts, setContracts] = useState<ContractItem[]>([]);

  // Toast Notification Queue
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Hero Carousel state
  const [heroShowcaseIdx, setHeroShowcaseIdx] = useState(0);

  // Selected property detail, deletion & form modals
  const [selectedProperty, setSelectedProperty] = useState<PropertyItem | null>(null);
  const [propertyToDelete, setPropertyToDelete] = useState<PropertyItem | null>(null);
  const [isDeletingProperty, setIsDeletingProperty] = useState(false);
  const [isPropertyFormOpen, setIsPropertyFormOpen] = useState(false);
  const [editingProperty, setEditingProperty] = useState<PropertyItem | null>(null);
  const [isLogoutConfirmOpen, setIsLogoutConfirmOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Search, Filters & Sort
  const [searchQuery, setSearchQuery] = useState('');
  const [filterOperation, setFilterOperation] = useState<'todos' | 'alquiler' | 'venta'>('todos');
  const [filterPropertyType, setFilterPropertyType] = useState<string>('todos');
  const [filterMaxPrice, setFilterMaxPrice] = useState<string>('');
  const [filterMinRooms, setFilterMinRooms] = useState<number>(0);
  const [filterMinSurface, setFilterMinSurface] = useState<string>('');
  const [filterFeatures, setFilterFeatures] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<'fecha_desc' | 'precio_asc' | 'precio_desc'>('fecha_desc');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  // AI Smart Search
  const [aiQuery, setAiQuery] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AISmartSearchResponse | null>(null);

  // Limpiar los inputs de búsqueda automáticamente al cambiar de sección para que no quede texto viejo sin limpiar
  useEffect(() => {
    setAiQuery('');
    setSearchQuery('');
  }, [activeSection]);

  // Per-user favorites and per-user comparator
  const favoriteIds = useMemo(() => {
    if (!currentUser) return [];
    return Array.from(
      new Set(
        allFavorites
          .filter((f) => f.userId === currentUser.uid)
          .map((f) => f.propertyId)
      )
    );
  }, [allFavorites, currentUser]);

  const rawComparedIds = currentUser ? userComparedIds : guestComparedIds;
  const comparedIds = useMemo(
    () => rawComparedIds.filter((id) => properties.some((p) => p.id === id)),
    [rawComparedIds, properties]
  );

  // Persist guest comparisons locally on this device
  useEffect(() => {
    try {
      localStorage.setItem(COMPARE_GUEST_STORAGE_KEY, JSON.stringify(guestComparedIds));
    } catch {
      // ignore
    }
  }, [guestComparedIds]);

  // Sync logged-in user comparisons across devices in real time via Firestore
  useEffect(() => {
    const uid = currentUser?.uid;
    if (!uid) {
      setUserComparedIds([]);
      return;
    }

    setUserComparedIds(loadLocalComparedIds(`${COMPARE_USER_CACHE_PREFIX}${uid}`));

    let active = true;
    const compQuery = query(
      collection(db, 'comparisons'),
      where('userId', '==', uid),
      limit(20)
    );
    const unsub = onSnapshot(
      compQuery,
      (snap) => {
        if (!active) return;
        const nextIds = Array.from(
          new Set(
            snap.docs
              .map(
                (d) =>
                  d.data() as {
                    userId?: string;
                    propertyId?: string;
                    createdAtIso?: string;
                  }
              )
              .sort((a, b) => (a.createdAtIso || '').localeCompare(b.createdAtIso || ''))
              .map((item) => item.propertyId)
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          )
        ).slice(0, 4);
        setUserComparedIds(nextIds);
        try {
          localStorage.setItem(`${COMPARE_USER_CACHE_PREFIX}${uid}`, JSON.stringify(nextIds));
        } catch {
          // ignore
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'comparisons')
    );

    return () => {
      active = false;
      unsub();
    };
  }, [currentUser?.uid]);

  const notify = (type: 'success' | 'error' | 'info', title: string, description?: string) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { id, type, title, description }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  };

  const pushUserNotification = async (
    targetUserId: string,
    title: string,
    message: string,
    type: 'success' | 'info' | 'warning' = 'info',
    extra?: {
      targetSubView?: string;
      targetClaimId?: string;
      claimCode?: string;
      targetPropertyId?: string;
      targetInquiryId?: string;
    }
  ) => {
    if (!targetUserId || !targetUserId.trim()) return;
    const id = sanitizeId(`notif_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`);
    const newNotif: NotificationItem = {
      id,
      userId: targetUserId,
      title: truncateText(title, 150),
      message: truncateText(message, 700),
      type,
      read: false,
      targetSubView: extra?.targetSubView,
      targetClaimId: extra?.targetClaimId,
      claimCode: extra?.claimCode,
      targetPropertyId: extra?.targetPropertyId,
      targetInquiryId: extra?.targetInquiryId,
      createdAtIso: new Date().toISOString(),
    };
    setNotifications((prev) =>
      prev.some((n) => n.id === id) ? prev : [newNotif, ...prev]
    );
    try {
      await setDoc(doc(db, 'notifications', id), newNotif);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `notifications/${id}`);
    }
  };

  const approvedProperties = useMemo(
    () => properties.filter((p) => p.publicationStatus === 'aprobada' && p.availability !== 'alquilada' && p.availability !== 'vendida'),
    [properties]
  );

  const availableAgents = useMemo(
    () => users.filter((u) => u.role === 'agente' && u.active),
    [users]
  );



  // Seed initial data into Firestore if collections are empty & attach real-time listeners
  useEffect(() => {
    let mounted = true;

    async function bootstrapFirestore() {
      try {
        for (const u of INITIAL_USERS) {
          try {
            const userDocRef = doc(db, 'app_users', u.uid);
            const userSnap = await getDoc(userDocRef);
            if (!userSnap.exists()) {
              await setDoc(userDocRef, u);
            }
          } catch (e) {
            console.warn('Seed demo user error:', e);
          }
        }

        // Limpiar cualquier perfil generado por error previo de bootstrap admin automático
        try {
          const legacyAdminSnap = await getDocs(
            query(collection(db, 'app_users'), where('email', '==', 'programacionkeichi@gmail.com'))
          );
          for (const d of legacyAdminSnap.docs) {
            const data = d.data() as Partial<UserProfile>;
            if (data.role === 'administrador' && data.agencyName === 'ClaveHogar Administración') {
              await deleteDoc(doc(db, 'app_users', d.id));
            }
          }
        } catch (e) {
          console.warn('Cleanup legacy bootstrap admin check:', e);
        }

        const propsSnap = await getDocs(collection(db, 'properties'));
        if (propsSnap.empty) {
          for (const p of INITIAL_PROPERTIES) {
            await setDoc(doc(db, 'properties', p.id), p);
          }
          for (const v of INITIAL_VISITS) {
            await setDoc(doc(db, 'visits', v.id), v);
          }
          for (const inq of INITIAL_INQUIRIES) {
            await setDoc(doc(db, 'inquiries', inq.id), inq);
          }
          for (const op of INITIAL_OPERATIONS) {
            await setDoc(doc(db, 'operations', op.id), op);
          }
          for (const cat of INITIAL_CATEGORIES) {
            await setDoc(doc(db, 'categories', cat.id), cat);
          }
          for (const notif of INITIAL_NOTIFICATIONS) {
            await setDoc(doc(db, 'notifications', notif.id), notif);
          }
        }
      } catch (err) {
        console.warn('Firestore initial seed check:', err);
      }
    }

    bootstrapFirestore();

    const getStoredAvatars = (): Record<string, string> => {
      try {
        const raw = localStorage.getItem('clavehogar_user_avatars');
        return raw ? (JSON.parse(raw) as Record<string, string>) : {};
      } catch {
        return {};
      }
    };

    const unsubUsers = onSnapshot(
      collection(db, 'app_users'),
      (snap) => {
        if (!mounted) return;
        const storedAvatars = getStoredAvatars();
        const userMap = new Map<string, UserProfile>();

        // 1. Cargamos primero los usuarios reales guardados en Firestore (solo si tienen email válido)
        snap.docs.forEach((d) => {
          const raw = d.data() as Partial<UserProfile>;
          const uid = raw.uid || d.id;
          const email = (raw.email || '').trim().toLowerCase();
          if (!email) return;

          const cachedPhoto =
            storedAvatars[uid] ?? storedAvatars[email];

          const profile: UserProfile = {
            uid,
            displayName: raw.displayName || email.split('@')[0] || 'Usuario',
            email: raw.email!.trim(),
            phone: raw.phone || '+54 9 11 4000-0000',
            address: raw.address || 'Buenos Aires, Argentina',
            dni: raw.dni || '',
            role: (raw.role as UserRole) || 'cliente',
            isAlsoOwner: Boolean(raw.isAlsoOwner),
            active: raw.active !== false,
            agencyName: raw.agencyName || '',
            bio: raw.bio || '',
            photoUrl: raw.photoUrl || cachedPhoto || '',
          };

          userMap.set(`email:${email}`, profile);
          if (uid) userMap.set(`uid:${uid}`, profile);
        });

        // 2. Solo incorporamos las cuentas demo oficiales si NI su email NI su UID existen en Firestore
        for (const demoUser of INITIAL_USERS) {
          const demoEmail = demoUser.email.trim().toLowerCase();
          const demoUid = demoUser.uid;
          if (!userMap.has(`email:${demoEmail}`) && !userMap.has(`uid:${demoUid}`)) {
            const cachedPhoto =
              storedAvatars[demoUid] ?? storedAvatars[demoEmail];
            const profile: UserProfile = {
              ...demoUser,
              email: demoUser.email.trim(),
              photoUrl: demoUser.photoUrl || cachedPhoto || '',
            };
            userMap.set(`email:${demoEmail}`, profile);
            userMap.set(`uid:${demoUid}`, profile);
          }
        }

        // 3. Extraemos la lista final deduplicada sin repetir ni por email ni por UID
        const seenEmails = new Set<string>();
        const seenUids = new Set<string>();
        const uniqueList: UserProfile[] = [];

        userMap.forEach((user) => {
          const emailNorm = (user.email || '').trim().toLowerCase();
          const uid = user.uid || '';
          if (emailNorm && seenEmails.has(emailNorm)) return;
          if (uid && seenUids.has(uid)) return;
          if (emailNorm) seenEmails.add(emailNorm);
          if (uid) seenUids.add(uid);
          uniqueList.push(user);
        });

        setUsers(uniqueList);
        saveCachedUsers(uniqueList);

        // 4. Si el usuario logueado (no demo) fue eliminado o se le borró el email en Firestore, cerrar sesión
        const activeUser = currentUserRef.current;
        if (
          activeUser &&
          !isDemoSessionRef.current &&
          authFlowInProgressRef.current === null &&
          !snap.metadata.fromCache
        ) {
          const activeEmail = (activeUser.email || '').trim().toLowerCase();
          const isOfficialDemo = Object.values(DEMO_ROLE_EMAILS).some(
            (m) => m.toLowerCase() === activeEmail
          );
          if (!isOfficialDemo) {
            const stillExistsInFirestore = snap.docs.some((d) => {
              const raw = d.data() as Partial<UserProfile>;
              const docEmail = (raw.email || '').trim().toLowerCase();
              const docUid = raw.uid || d.id;
              return (
                Boolean(docEmail) &&
                docEmail === activeEmail &&
                (docUid === activeUser.uid || d.id === activeUser.uid || docEmail === activeEmail) &&
                raw.active !== false
              );
            });
            if (!stillExistsInFirestore) {
              setCurrentUser(null);
              try {
                localStorage.removeItem('clavehogar_active_session');
              } catch {
                // ignore
              }
              signOut(auth).catch(() => {});
            }
          }
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'app_users')
    );

    const unsubProps = onSnapshot(
      collection(db, 'properties'),
      (snap) => {
        if (!mounted || snap.empty) return;
        const uniqueMap = new Map<string, PropertyItem>();
        snap.docs.forEach((d) => {
          const raw = d.data() as PropertyItem;
          const id = raw.id || d.id;
          const resolvedImages = resolvePropertyImages(raw.images, id);

          const hasLegacyLocalPath =
            Array.isArray(raw.images) &&
            raw.images.some(
              (img) =>
                typeof img === 'string' &&
                !img.startsWith('http://') &&
                !img.startsWith('https://') &&
                !img.startsWith('data:image/')
            );
          if (hasLegacyLocalPath) {
            updateDoc(doc(db, 'properties', d.id), { images: resolvedImages }).catch(() => {});
          }

          uniqueMap.set(id, {
            ...raw,
            id,
            images: resolvedImages,
          });
        });
        const nextProps = Array.from(uniqueMap.values());
        setProperties(nextProps);
        saveCachedProperties(nextProps);
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'properties')
    );

    const unsubVisits = onSnapshot(
      collection(db, 'visits'),
      (snap) => {
        if (!mounted) return;
        if (!snap.empty) {
          setVisits(snap.docs.map((d) => d.data() as VisitItem));
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'visits')
    );

    const unsubInquiries = onSnapshot(
      collection(db, 'inquiries'),
      (snap) => {
        if (!mounted) return;
        if (!snap.empty) {
          setInquiries(snap.docs.map((d) => d.data() as InquiryItem));
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'inquiries')
    );

    const unsubOperations = onSnapshot(
      collection(db, 'operations'),
      (snap) => {
        if (!mounted) return;
        if (!snap.empty) {
          setOperations(snap.docs.map((d) => d.data() as OperationItem));
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'operations')
    );

    const unsubClaims = onSnapshot(
      collection(db, 'claims'),
      (snap) => {
        if (!mounted) return;
        setClaims(snap.docs.map((d) => ({ ...d.data(), id: d.id }) as ClaimItem));
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'claims')
    );

    const unsubCategories = onSnapshot(
      collection(db, 'categories'),
      (snap) => {
        if (!mounted) return;
        setCategories(snap.docs.map((d) => ({ ...d.data(), id: d.id }) as CategoryConfigItem));
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'categories')
    );

    const unsubNotifs = onSnapshot(
      collection(db, 'notifications'),
      (snap) => {
        if (!mounted || snap.empty) return;
        const sorted = snap.docs
          .map((d) => d.data() as NotificationItem)
          .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
        setNotifications(sorted);
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'notifications')
    );

    const unsubFavs = onSnapshot(
      collection(db, 'favorites'),
      (snap) => {
        if (!mounted) return;
        const favList = snap.docs.map(
          (d) => d.data() as { userId: string; propertyId: string }
        );
        setAllFavorites(favList);
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'favorites')
    );

    const unsubContracts = onSnapshot(
      collection(db, 'contracts'),
      (snap) => {
        if (!mounted) return;
        if (!snap.empty) {
          setContracts(snap.docs.map((d) => d.data() as ContractItem));
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'contracts')
    );

    return () => {
      mounted = false;
      unsubUsers();
      unsubProps();
      unsubVisits();
      unsubInquiries();
      unsubOperations();
      unsubClaims();
      unsubCategories();
      unsubNotifs();
      unsubFavs();
      unsubContracts();
    };
  }, []);

  const buildFirebaseUserProfileFromRaw = (
    firebaseUser: FirebaseUser,
    uid: string,
    emailLower: string,
    raw: Partial<UserProfile>
  ): UserProfile => ({
    uid,
    displayName: truncateText(
      raw.displayName || firebaseUser.displayName || emailLower.split('@')[0] || 'Usuario ClaveHogar',
      SCHEMA_LIMITS.DISPLAY_NAME_MAX
    ),
    email: truncateText(raw.email || emailLower, SCHEMA_LIMITS.EMAIL_MAX),
    phone: truncateText(raw.phone || '+54 9 11 4500-1200', SCHEMA_LIMITS.PHONE_MAX),
    address: truncateText(raw.address || 'Buenos Aires, Argentina', SCHEMA_LIMITS.ADDRESS_MAX),
    dni: truncateText(raw.dni || '', SCHEMA_LIMITS.DNI_MAX),
    role: (raw.role as UserRole) || 'cliente',
    isAlsoOwner: Boolean(raw.isAlsoOwner),
    active: raw.active !== false,
    agencyName: truncateText(raw.agencyName || '', SCHEMA_LIMITS.AGENCY_MAX),
    bio: truncateText(raw.bio || '', SCHEMA_LIMITS.BIO_MAX),
    photoUrl: raw.photoUrl || firebaseUser.photoURL || '',
  });

  const findRegisteredFirebaseUserProfile = async (
    firebaseUser: FirebaseUser
  ): Promise<{ profile: UserProfile; firestoreDocId: string } | null> => {
    const uid = sanitizeId(firebaseUser.uid);
    const rawEmail = (firebaseUser.email || '').trim();
    const emailLower = truncateText(rawEmail.toLowerCase(), SCHEMA_LIMITS.EMAIL_MAX);
    if (!emailLower) return null;

    // 1. Consultar DIRECTAMENTE al servidor de Firestore por UID y validar que el email siga presente y coincida
    try {
      const snap = await getDocFromServer(doc(db, 'app_users', uid));
      if (snap.exists()) {
        const raw = snap.data() as Partial<UserProfile>;
        const docEmailLower = (raw.email || '').trim().toLowerCase();
        if (
          emailLower === 'programacionkeichi@gmail.com' &&
          raw.role === 'administrador' &&
          raw.agencyName === 'ClaveHogar Administración'
        ) {
          await deleteDoc(doc(db, 'app_users', uid)).catch(() => {});
          return null;
        }
        // Si se borró el campo email en la base de datos o no coincide, NO se considera registrado
        if (docEmailLower && docEmailLower === emailLower) {
          return {
            profile: buildFirebaseUserProfileFromRaw(firebaseUser, uid, emailLower, raw),
            firestoreDocId: snap.id,
          };
        }
      }
    } catch (err) {
      console.warn('Could not read existing user doc from Firestore server:', err);
    }

    // 2. Buscar DIRECTAMENTE en el servidor de Firestore por campo email
    try {
      let qSnap = await getDocsFromServer(
        query(collection(db, 'app_users'), where('email', '==', emailLower))
      );
      if (qSnap.empty && rawEmail && rawEmail !== emailLower) {
        qSnap = await getDocsFromServer(
          query(collection(db, 'app_users'), where('email', '==', rawEmail))
        );
      }
      if (!qSnap.empty) {
        const matchedDoc = qSnap.docs[0];
        const raw = matchedDoc.data() as Partial<UserProfile>;
        const docEmailLower = (raw.email || '').trim().toLowerCase();
        if (
          emailLower === 'programacionkeichi@gmail.com' &&
          raw.role === 'administrador' &&
          raw.agencyName === 'ClaveHogar Administración'
        ) {
          await deleteDoc(doc(db, 'app_users', matchedDoc.id)).catch(() => {});
          return null;
        }
        if (docEmailLower && docEmailLower === emailLower) {
          return {
            profile: buildFirebaseUserProfileFromRaw(firebaseUser, uid, emailLower, raw),
            firestoreDocId: matchedDoc.id,
          };
        }
      }
    } catch (err) {
      console.warn('Could not query user by email from Firestore server:', err);
    }

    // 3. Permitir respaldo solo para las 4 cuentas oficiales demo (@clavehogar.com)
    const isOfficialDemo = Object.values(DEMO_ROLE_EMAILS).some(
      (demoMail) => demoMail.toLowerCase() === emailLower
    );
    if (isOfficialDemo) {
      const demoExisting = INITIAL_USERS.find(
        (u) => u.email.toLowerCase() === emailLower
      );
      if (demoExisting) {
        return {
          profile: buildFirebaseUserProfileFromRaw(firebaseUser, uid, emailLower, demoExisting),
          firestoreDocId: demoExisting.uid,
        };
      }
    }

    return null;
  };

  const registerNewClientProfileFromFirebaseUser = async (
    firebaseUser: FirebaseUser
  ): Promise<UserProfile> => {
    const uid = sanitizeId(firebaseUser.uid);
    const rawEmail = (firebaseUser.email || 'usuario@clavehogar.com').trim();
    const emailLower = truncateText(rawEmail.toLowerCase(), SCHEMA_LIMITS.EMAIL_MAX);
    const displayName = truncateText(
      firebaseUser.displayName || emailLower.split('@')[0] || 'Usuario ClaveHogar',
      SCHEMA_LIMITS.DISPLAY_NAME_MAX
    );

    const newProfile: UserProfile = {
      uid,
      displayName,
      email: emailLower,
      phone: '+54 9 11 4500-1200',
      address: 'Buenos Aires, Argentina',
      dni: '',
      role: 'cliente',
      isAlsoOwner: false,
      active: true,
      agencyName: '',
      bio: 'Cliente registrado en ClaveHogar.',
      photoUrl: firebaseUser.photoURL || '',
    };

    try {
      // Sobrescribe por completo el documento para garantizar estrictamente role: 'cliente' e isAlsoOwner: false
      await setDoc(doc(db, 'app_users', uid), newProfile);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `app_users/${uid}`);
    }

    setCurrentUser(newProfile);
    setUsers((prev) => {
      const next = [
        newProfile,
        ...prev.filter(
          (u) => u.uid !== uid && u.email.toLowerCase() !== emailLower
        ),
      ];
      saveCachedUsers(next);
      return next;
    });
    setActiveSubView(getDefaultSubViewForRole('cliente'));
    return newProfile;
  };

  // Sync Firebase Auth without wiping out quick-access demo sessions or auto-creating unregistered users
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      if (isDemoSessionRef.current || authFlowInProgressRef.current !== null) {
        return;
      }
      if (!user) {
        setCurrentUser(null);
        return;
      }
      const matched = await findRegisteredFirebaseUserProfile(user);
      if (!matched || !matched.profile.active) {
        setCurrentUser(null);
        try {
          localStorage.removeItem('clavehogar_active_session');
        } catch {
          // ignore
        }
        await signOut(auth).catch(() => {});
        return;
      }
      setCurrentUser(matched.profile);
      setUsers((prev) => {
        const next = [
          matched.profile,
          ...prev.filter(
            (u) =>
              u.uid !== matched.profile.uid &&
              u.email.toLowerCase() !== matched.profile.email.toLowerCase()
          ),
        ];
        saveCachedUsers(next);
        return next;
      });
    });
    return () => unsubAuth();
  }, []);

  // Keep selectedProperty in sync when properties update in Firestore
  useEffect(() => {
    if (!selectedProperty) return;
    const fresh = properties.find((p) => p.id === selectedProperty.id);
    if (fresh) setSelectedProperty(fresh);
  }, [properties, selectedProperty]);

  // Sincronizar automáticamente la condición de propietario solo si coincide por UID exacto con una publicación suya
  useEffect(() => {
    if (!currentUser || currentUser.role !== 'cliente' || currentUser.isAlsoOwner) return;
    const hasOwnedPropertiesByUid = properties.some(
      (p) => Boolean(p.ownerId) && p.ownerId === currentUser.uid
    );
    if (hasOwnedPropertiesByUid) {
      const updatedUser: UserProfile = { ...currentUser, isAlsoOwner: true };
      setCurrentUser(updatedUser);
      setUsers((prev) => {
        const next = prev.map((u) => (u.uid === updatedUser.uid ? updatedUser : u));
        saveCachedUsers(next);
        return next;
      });
      setDoc(doc(db, 'app_users', currentUser.uid), { isAlsoOwner: true }, { merge: true }).catch(() => {});
    }
  }, [currentUser, properties]);

  // Al navegar al Catálogo, nos aseguramos de que el input de búsqueda de texto esté limpio
  useEffect(() => {
    if (activeSection === 'catalogo') {
      setSearchQuery('');
    }
  }, [activeSection]);

  // Derived Catalog Lists
  const activePropertyTypes = useMemo(
    () => categories.filter((c) => c.kind === 'tipo_inmueble' && c.active).map((c) => c.name),
    [categories]
  );

  const activeFeatures = useMemo(
    () => categories.filter((c) => c.kind === 'caracteristica' && c.active).map((c) => c.name),
    [categories]
  );

  const filteredProperties = useMemo(() => {
    return approvedProperties
      .filter((p) => {
        if (filterOperation !== 'todos' && p.operationType !== filterOperation) return false;
        if (filterPropertyType !== 'todos' && p.propertyType !== filterPropertyType) return false;
        if (filterMaxPrice && p.price > Number(filterMaxPrice)) return false;
        if (filterMinRooms > 0 && p.rooms < filterMinRooms) return false;
        if (filterMinSurface && p.surface < Number(filterMinSurface)) return false;
        if (filterFeatures.length > 0) {
          const hasAll = filterFeatures.every((f) => p.features.includes(f));
          if (!hasAll) return false;
        }
        if (searchQuery.trim()) {
          const qNorm = normalizeSearchText(searchQuery);
          const propNorm = normalizeSearchText(
            `${p.title} ${p.location} ${p.address} ${p.description} ${p.propertyType}`
          );
          const asksCabaSynonyms =
            qNorm.includes('ciudad de buenos aires') ||
            qNorm.includes('capital federal') ||
            qNorm === 'caba' ||
            qNorm === 'capital';
          const isPropCaba =
            propNorm.includes('caba') ||
            propNorm.includes('ciudad de buenos aires') ||
            propNorm.includes('capital federal') ||
            propNorm.includes('palermo') ||
            propNorm.includes('belgrano') ||
            propNorm.includes('recoleta') ||
            propNorm.includes('colegiales') ||
            propNorm.includes('puerto madero') ||
            propNorm.includes('nunez') ||
            propNorm.includes('caballito');

          const matchText =
            propNorm.includes(qNorm) || (asksCabaSynonyms && isPropCaba);
          if (!matchText) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'precio_asc') return a.price - b.price;
        if (sortBy === 'precio_desc') return b.price - a.price;
        return new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime();
      });
  }, [
    properties,
    filterOperation,
    filterPropertyType,
    filterMaxPrice,
    filterMinRooms,
    filterMinSurface,
    filterFeatures,
    searchQuery,
    sortBy,
  ]);

  const comparedProperties = useMemo(
    () => properties.filter((p) => comparedIds.includes(p.id)),
    [properties, comparedIds]
  );

  const myNotifications = useMemo(() => {
    if (!currentUser) return [];
    return notifications.filter((n) => n.userId === currentUser.uid);
  }, [notifications, currentUser]);

  const unreadCount = myNotifications.filter((n) => !n.read).length;

  // ============================================================================
  // AUTHENTICATION & ROLE HANDLERS
  // ============================================================================
  const openAuthModal = (mode: AuthModalMode) => {
    setIsSideMenuOpen(false);
    setShowNotifDropdown(false);
    setAuthModalMode(mode);
    setIsAuthModalOpen(true);
  };

  const handleGoogleLogin = async (
    intent: 'login' | 'register'
  ): Promise<{
    ok: boolean;
    reason?: 'not_registered' | 'already_registered' | 'suspended' | 'cancelled' | 'error';
    message?: string;
  }> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const msg =
        'Sin conexión a internet. Conectate para iniciar sesión o registrarte con Google.';
      notify('error', 'Sin conexión a internet', msg);
      return { ok: false, reason: 'error', message: msg };
    }
    authFlowInProgressRef.current = intent;
    try {
      isDemoSessionRef.current = false;
      try {
        localStorage.removeItem('clavehogar_active_session');
      } catch {
        // ignore
      }
      const result = await signInWithPopup(auth, googleProvider);
      const additionalInfo = getAdditionalUserInfo(result);
      const matched = await findRegisteredFirebaseUserProfile(result.user);

      if (intent === 'login') {
        if (!matched) {
          if (additionalInfo?.isNewUser) {
            await result.user.delete().catch(() => {});
          }
          await signOut(auth).catch(() => {});
          setCurrentUser(null);
          const msg =
            'Esta cuenta de Google todavía no está registrada en ClaveHogar. Por favor, registrate primero desde "Crear cuenta".';
          notify('error', 'Cuenta no registrada', msg);
          return { ok: false, reason: 'not_registered', message: msg };
        }

        const existingProfile = matched.profile;
        if (!existingProfile.active) {
          await signOut(auth).catch(() => {});
          setCurrentUser(null);
          const msg = 'Tu cuenta está desactivada por el administrador.';
          notify('error', 'Cuenta suspendida', msg);
          return { ok: false, reason: 'suspended', message: msg };
        }

        setCurrentUser(existingProfile);
        setUsers((prev) => {
          const next = [
            existingProfile,
            ...prev.filter(
              (u) =>
                u.uid !== existingProfile.uid &&
                u.email.toLowerCase() !== existingProfile.email.toLowerCase()
            ),
          ];
          saveCachedUsers(next);
          return next;
        });
        setActiveSubView(getDefaultSubViewForRole(existingProfile.role));
        notify(
          'success',
          `¡Bienvenido/a, ${existingProfile.displayName}!`,
          `Ingresaste con Google (${existingProfile.role}).`
        );
        return { ok: true };
      }

      // intent === 'register'
      if (matched) {
        await signOut(auth).catch(() => {});
        setCurrentUser(null);
        const msg =
          'Esta cuenta de Google ya está registrada en ClaveHogar. Iniciá sesión desde "Iniciar sesión".';
        notify('info', 'Cuenta ya registrada', msg);
        return { ok: false, reason: 'already_registered', message: msg };
      }

      await registerNewClientProfileFromFirebaseUser(result.user);
      notify(
        'success',
        'Cuenta creada con Google',
        'Te registraste como Cliente. Podés convertirte también en Propietario desde tu misma cuenta cuando quieras publicar un inmueble.'
      );
      return { ok: true };
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: string }).code || '')
          : '';
      console.error('Google Sign-In error:', code, err);

      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        notify(
          'info',
          'Acceso con Google cancelado',
          'Cerraste la ventana de Google antes de completar el ingreso.'
        );
        return { ok: false, reason: 'cancelled' };
      } else if (code === 'auth/popup-blocked') {
        const msg =
          'Habilitá las ventanas emergentes en tu navegador para continuar con Google.';
        notify('error', 'Ventana emergente bloqueada', msg);
        return { ok: false, reason: 'error', message: msg };
      } else if (code === 'auth/unauthorized-domain') {
        const msg = 'Este dominio no está autorizado en Firebase Authentication.';
        notify('error', 'Dominio no autorizado', msg);
        return { ok: false, reason: 'error', message: msg };
      } else if (code === 'auth/operation-not-allowed') {
        const msg = 'El proveedor de Google no está habilitado en Firebase Authentication.';
        notify('error', 'Acceso con Google deshabilitado', msg);
        return { ok: false, reason: 'error', message: msg };
      } else if (code === 'auth/account-exists-with-different-credential') {
        const msg =
          'Ya existe una cuenta con ese correo. Iniciá sesión con tu correo y contraseña.';
        notify('error', 'Cuenta registrada con contraseña', msg);
        return { ok: false, reason: 'error', message: msg };
      } else if (code === 'auth/network-request-failed') {
        const msg = 'Verificá tu conexión a internet e intentá nuevamente.';
        notify('error', 'Error de conexión', msg);
        return { ok: false, reason: 'error', message: msg };
      } else {
        const msg = code
          ? `Error de autenticación (${code}). Intentá nuevamente o ingresá con correo y contraseña.`
          : 'Intentá nuevamente o ingresá con tu correo y contraseña.';
        notify('error', 'No se pudo iniciar con Google', msg);
        return { ok: false, reason: 'error', message: msg };
      }
    } finally {
      authFlowInProgressRef.current = null;
    }
  };

  const findOfficialDemoProfileByEmail = (emailLower: string): UserProfile | undefined => {
    const isOfficialDemo = Object.values(DEMO_ROLE_EMAILS).some(
      (demoMail) => demoMail.toLowerCase() === emailLower
    );
    if (!isOfficialDemo) return undefined;
    return (
      users.find((u) => u.email.toLowerCase() === emailLower) ||
      INITIAL_USERS.find((u) => u.email.toLowerCase() === emailLower)
    );
  };

  const handleLoginSubmit = async (email: string, password: string): Promise<boolean> => {
    const emailClean = email.trim().toLowerCase();
    const officialDemoProfile = findOfficialDemoProfileByEmail(emailClean);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      notify(
        'error',
        'Sin conexión a internet',
        'Conectate a internet para iniciar sesión en tu cuenta.'
      );
      return false;
    }

    authFlowInProgressRef.current = 'login';
    try {
      isDemoSessionRef.current = false;
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);

      let profile: UserProfile | null = null;
      try {
        const snap = await getDocFromServer(doc(db, 'app_users', cred.user.uid));
        if (snap.exists()) {
          const raw = snap.data() as Partial<UserProfile>;
          const docEmailLower = (raw.email || '').trim().toLowerCase();
          if (docEmailLower && docEmailLower === emailClean) {
            profile = {
              uid: cred.user.uid,
              displayName: raw.displayName || cred.user.displayName || emailClean.split('@')[0],
              email: raw.email!,
              phone: raw.phone || '+54 9 11 4000-0000',
              address: raw.address || 'Buenos Aires, Argentina',
              dni: raw.dni || '',
              role: (raw.role as UserRole) || 'cliente',
              isAlsoOwner: Boolean(raw.isAlsoOwner),
              active: raw.active !== false,
              agencyName: raw.agencyName || '',
              bio: raw.bio || '',
              photoUrl: raw.photoUrl || cred.user.photoURL || '',
            };
          }
        }
        if (!profile) {
          const qSnap = await getDocsFromServer(
            query(collection(db, 'app_users'), where('email', '==', emailClean))
          );
          if (!qSnap.empty) {
            const raw = qSnap.docs[0].data() as Partial<UserProfile>;
            const docEmailLower = (raw.email || '').trim().toLowerCase();
            if (docEmailLower && docEmailLower === emailClean) {
              profile = {
                uid: cred.user.uid,
                displayName: raw.displayName || cred.user.displayName || emailClean.split('@')[0],
                email: raw.email!,
                phone: raw.phone || '+54 9 11 4000-0000',
                address: raw.address || 'Buenos Aires, Argentina',
                dni: raw.dni || '',
                role: (raw.role as UserRole) || 'cliente',
                isAlsoOwner: Boolean(raw.isAlsoOwner),
                active: raw.active !== false,
                agencyName: raw.agencyName || '',
                bio: raw.bio || '',
                photoUrl: raw.photoUrl || cred.user.photoURL || '',
              };
            }
          }
        }
      } catch (e) {
        console.warn('Error reading fresh user doc on login:', e);
      }

      if (!profile && officialDemoProfile) {
        profile = officialDemoProfile;
      }

      if (!profile) {
        await signOut(auth).catch(() => {});
        notify(
          'error',
          'Cuenta no registrada en la base de datos',
          'Tu correo no figura registrado en ClaveHogar. Por favor, registrate primero desde "Crear cuenta".'
        );
        return false;
      }
      if (!profile.active) {
        notify('error', 'Cuenta suspendida', 'Tu cuenta está desactivada por el administrador.');
        await signOut(auth);
        return false;
      }

      setCurrentUser(profile);
      setActiveSubView(getDefaultSubViewForRole(profile.role));
      notify('success', `¡Bienvenido/a, ${profile.displayName}!`, `Ingresaste con tu cuenta de ${profile.role}.`);
      return true;
    } catch (err: any) {
      const cleanPassword = password.trim();
      // El acceso rápido con clave 123456 aplica exclusivamente a las 4 cuentas oficiales demo (@clavehogar.com)
      if (officialDemoProfile && cleanPassword === '123456') {
        if (!officialDemoProfile.active) {
          notify('error', 'Cuenta suspendida', 'Esta cuenta está desactivada por el administrador.');
          return false;
        }
        await signOut(auth).catch(() => {});
        isDemoSessionRef.current = true;
        try {
          localStorage.setItem('clavehogar_active_session', JSON.stringify(officialDemoProfile));
        } catch {}
        setCurrentUser(officialDemoProfile);
        setActiveSubView(getDefaultSubViewForRole(officialDemoProfile.role));
        notify(
          'success',
          `¡Bienvenido/a, ${officialDemoProfile.displayName}!`,
          `Ingresaste con la cuenta ${officialDemoProfile.email} (${officialDemoProfile.role}).`
        );
        return true;
      }

      const msg =
        err?.code === 'auth/wrong-password' || err?.code === 'auth/invalid-credential'
          ? 'Correo o contraseña incorrectos.'
          : err?.code === 'auth/user-not-found'
          ? 'No existe una cuenta con ese correo.'
          : err?.code === 'auth/too-many-requests'
          ? 'Demasiados intentos. Probá más tarde.'
          : 'No se pudo iniciar sesión. Verificá tu correo y contraseña.';
      notify('error', 'Error al iniciar sesión', msg);
      return false;
    } finally {
      authFlowInProgressRef.current = null;
    }
  };

  const handleRegisterSubmit = async (data: {
    displayName: string;
    email: string;
    password: string;
    phone: string;
    address: string;
    dni: string;
  }): Promise<boolean> => {
    if (!data.displayName || !data.email || !data.password || !data.phone || !data.dni) {
      notify('error', 'Error: faltan completar campos', 'Completá todos los campos obligatorios del registro.');
      return false;
    }

    const emailLower = data.email.trim().toLowerCase();
    if (Object.values(DEMO_ROLE_EMAILS).some((m) => m.toLowerCase() === emailLower)) {
      notify(
        'error',
        'Correo reservado',
        'Las cuentas oficiales @clavehogar.com ya existen para demostración. Usá otro correo para registrarte.'
      );
      return false;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      notify(
        'error',
        'Sin conexión a internet',
        'Necesitás conexión a internet para crear una cuenta nueva.'
      );
      return false;
    }

    authFlowInProgressRef.current = 'register';
    try {
      isDemoSessionRef.current = false;
      const cred = await createUserWithEmailAndPassword(auth, data.email.trim(), data.password);
      await updateProfile(cred.user, { displayName: data.displayName });

      const newUser: UserProfile = {
        uid: cred.user.uid,
        displayName: data.displayName,
        email: data.email.trim(),
        phone: data.phone,
        address: data.address,
        dni: data.dni,
        role: 'cliente',
        isAlsoOwner: false,
        active: true,
        agencyName: '',
        bio: 'Cliente registrado en ClaveHogar.',
        photoUrl: '',
      };

      await setDoc(doc(db, 'app_users', cred.user.uid), newUser);
      setUsers((prev) => {
        const next = [newUser, ...prev.filter((u) => u.uid !== newUser.uid)];
        saveCachedUsers(next);
        return next;
      });
      setCurrentUser(newUser);
      setActiveSubView('cliente_favoritos');
      notify(
        'success',
        'Cuenta creada correctamente',
        'Te registraste como Cliente. Podés convertirte también en Propietario desde tu misma cuenta cuando quieras publicar un inmueble.'
      );
      return true;
    } catch (err: any) {
      const code = err?.code || 'desconocido';
      const humanMsg =
        code === 'auth/operation-not-allowed'
          ? 'El registro con email/contraseña no está habilitado en Firebase. Andá a Authentication → Sign-in method y activá Email/Password.'
          : code === 'auth/email-already-in-use'
          ? 'Ese correo ya está registrado. Probá iniciar sesión.'
          : code === 'auth/weak-password'
          ? 'La contraseña debe tener al menos 6 caracteres.'
          : code === 'auth/invalid-email'
          ? 'El correo no tiene un formato válido.'
          : code === 'permission-denied' || code === 'firestore/permission-denied'
          ? 'Firestore rechazó guardar el perfil. Revisá las reglas de seguridad.'
          : `No se pudo crear la cuenta. (${code})`;

      notify('error', 'Error al registrarte', humanMsg);
      return false;
    } finally {
      authFlowInProgressRef.current = null;
    }
  };

  const handlePasswordReset = async (email: string) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      notify(
        'error',
        'Sin conexión a internet',
        'Conectate a internet para enviar el correo de recuperación.'
      );
      return;
    }
    try {
      await sendPasswordResetEmail(auth, email);
      notify('info', 'Enlace enviado', `Revisá la casilla de ${email}.`);
    } catch {
      notify('error', 'No se pudo enviar el enlace', 'Verificá el correo ingresado.');
    }
  };

  /**
   * Acceso rápido: ESTRICTAMENTE las 4 cuentas oficiales con mail @clavehogar.com
   * (cliente@clavehogar.com, propietario@clavehogar.com, agente@clavehogar.com, admin@clavehogar.com)
   */
  const handleQuickRoleLogin = (role: UserRole) => {
    const officialEmail = DEMO_ROLE_EMAILS[role].toLowerCase();
    let cachedPhoto = '';
    try {
      const raw = localStorage.getItem('clavehogar_user_avatars');
      const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
      cachedPhoto = map[officialEmail] || '';
    } catch {
      // ignore
    }

    const baseTarget =
      users.find((u) => u.email.toLowerCase() === officialEmail) ||
      INITIAL_USERS.find((u) => u.email.toLowerCase() === officialEmail) ||
      INITIAL_USERS[0];
    const target: UserProfile = {
      ...baseTarget,
      photoUrl: baseTarget.photoUrl || cachedPhoto || '',
    };

    isDemoSessionRef.current = true;
    if (auth.currentUser) {
      signOut(auth).catch(() => {});
    }
    setCurrentUser(target);
    setActiveSubView(getDefaultSubViewForRole(target.role));
    notify(
      'success',
      `Sesión iniciada: ${target.displayName}`,
      `Ingresaste con la cuenta oficial ${target.email} (${target.role}).`
    );
  };

  const requestLogout = () => {
    setIsSideMenuOpen(false);
    setShowNotifDropdown(false);
    setIsLogoutConfirmOpen(true);
  };

  useEffect(() => {
    if (!isLogoutConfirmOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoggingOut) {
        setIsLogoutConfirmOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLogoutConfirmOpen, isLoggingOut]);

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      isDemoSessionRef.current = false;
      try {
        localStorage.removeItem('clavehogar_active_session');
      } catch {
        // ignore
      }
      try {
        await signOut(auth);
      } catch {
        // ignore
      }
      setCurrentUser(null);
      setIsSideMenuOpen(false);
      setShowNotifDropdown(false);
      setIsLogoutConfirmOpen(false);
      setActiveSection('catalogo');
      notify('info', 'Sesión cerrada correctamente', 'Has salido de tu cuenta.');
    } finally {
      setIsLoggingOut(false);
    }
  };

  const handleEnableOwnerRole = async () => {
    if (!currentUser) return;
    const updated: UserProfile = {
      ...currentUser,
      isAlsoOwner: true,
    };
    setCurrentUser(updated);
    setUsers((prev) => prev.map((u) => (u.uid === updated.uid ? updated : u)));
    try {
      await setDoc(doc(db, 'app_users', updated.uid), updated, { merge: true });
      setActiveSection('panel_rol');
      setActiveSubView('propietario_inmuebles');
      setIsSideMenuOpen(false);
      notify(
        'success',
        'Funciones de Propietario habilitadas',
        'Ahora conservás tus funciones de Cliente y podés publicar y administrar tus inmuebles desde "Mis propiedades".'
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo actualizar tu perfil en Firestore.');
      handleFirestoreError(err, OperationType.UPDATE, `app_users/${updated.uid}`);
    }
  };

  const handleUpdateProfile = async (partial: Partial<UserProfile>) => {
    if (!currentUser) return;
    const updated: UserProfile = { ...currentUser, ...partial };
    setCurrentUser(updated);
    setUsers((prev) =>
      prev.map((u) =>
        u.uid === updated.uid || u.email.toLowerCase() === updated.email.toLowerCase()
          ? updated
          : u
      )
    );

    if (partial.photoUrl !== undefined) {
      try {
        const raw = localStorage.getItem('clavehogar_user_avatars');
        const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
        map[updated.uid] = partial.photoUrl || '';
        map[updated.email.toLowerCase()] = partial.photoUrl || '';
        localStorage.setItem('clavehogar_user_avatars', JSON.stringify(map));
      } catch {
        // ignore storage quota errors
      }
    }

    try {
      await setDoc(doc(db, 'app_users', updated.uid), updated, { merge: true });
      notify(
        'success',
        'Perfil actualizado correctamente',
        'Tu foto y datos personales se guardaron y actualizaron en el icono de perfil y en Mi Espacio.'
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo actualizar tu perfil.');
      handleFirestoreError(err, OperationType.UPDATE, `app_users/${updated.uid}`);
    }
  };

  const handleDeleteOwnProfile = async (): Promise<boolean> => {
    if (!currentUser) return false;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      notify(
        'error',
        'Sin conexión a internet',
        'Necesitás conexión a internet para dar de baja tu cuenta de forma permanente.'
      );
      return false;
    }
    const isOfficialDemo = Object.values(DEMO_ROLE_EMAILS).some(
      (m) => m.toLowerCase() === currentUser.email.toLowerCase()
    );
    if (isOfficialDemo) {
      notify('error', 'Acción no permitida', 'Las cuentas oficiales @clavehogar.com no pueden eliminarse.');
      return false;
    }
    const uidToDelete = currentUser.uid;
    const emailToDelete = currentUser.email.toLowerCase();

    try {
      const userIdsToDelete = new Set<string>([uidToDelete]);
      const deleteRefs = new Map<string, ReturnType<typeof doc>>();
      const addDeleteRef = (col: string, id: string) => {
        if (!id) return;
        deleteRefs.set(`${col}/${id}`, doc(db, col, id));
      };

      addDeleteRef('app_users', uidToDelete);

      // 1. Buscar otros documentos de usuario con el mismo correo
      if (emailToDelete) {
        const dupUserSnap = await getDocsFromServer(
          query(collection(db, 'app_users'), where('email', '==', emailToDelete))
        ).catch(() => null);
        if (dupUserSnap && !dupUserSnap.empty) {
          dupUserSnap.docs.forEach((d) => {
            const data = d.data() as Partial<UserProfile>;
            if (data.uid) userIdsToDelete.add(data.uid);
            userIdsToDelete.add(d.id);
            addDeleteRef('app_users', d.id);
          });
        }
      }

      const targetUserIds = Array.from(userIdsToDelete);

      // 2. Propiedades propias del usuario + desasignar si era agente en propiedades de terceros
      const ownedPropertyIds = new Set<string>();
      properties.forEach((p) => {
        if (userIdsToDelete.has(p.ownerId)) {
          ownedPropertyIds.add(p.id);
          addDeleteRef('properties', p.id);
        }
      });

      const agentUnassignProps: PropertyItem[] = properties.filter(
        (p) =>
          !userIdsToDelete.has(p.ownerId) &&
          (userIdsToDelete.has(p.agentId || '') || userIdsToDelete.has(p.requestedAgentId || ''))
      );

      for (const uid of targetUserIds) {
        const propSnap = await getDocsFromServer(
          query(collection(db, 'properties'), where('ownerId', '==', uid))
        ).catch(() => null);
        if (propSnap && !propSnap.empty) {
          propSnap.docs.forEach((d) => {
            ownedPropertyIds.add(d.id);
            addDeleteRef('properties', d.id);
          });
        }
      }

      // 3. Favoritos del usuario o vinculados a sus propiedades eliminadas
      allFavorites.forEach((f) => {
        if (userIdsToDelete.has(f.userId) || ownedPropertyIds.has(f.propertyId)) {
          addDeleteRef('favorites', sanitizeId(`${f.userId}_${f.propertyId}`));
        }
      });
      for (const uid of targetUserIds) {
        const favSnap = await getDocsFromServer(
          query(collection(db, 'favorites'), where('userId', '==', uid))
        ).catch(() => null);
        favSnap?.docs.forEach((d) => addDeleteRef('favorites', d.id));
      }

      // 4. Visitas, Consultas, Operaciones, Contratos, Reclamos y Notificaciones asociados
      const collectByFields = async (
        col: string,
        fields: string[],
        values: string[]
      ) => {
        for (const field of fields) {
          for (const val of values) {
            if (!val) continue;
            const snap = await getDocsFromServer(
              query(collection(db, col), where(field, '==', val))
            ).catch(() => null);
            snap?.docs.forEach((d) => addDeleteRef(col, d.id));
          }
        }
      };

      const ownedPropIdList = Array.from(ownedPropertyIds);

      visits.forEach((v) => {
        if (
          userIdsToDelete.has(v.clientId) ||
          userIdsToDelete.has(v.ownerId) ||
          userIdsToDelete.has(v.agentId || '') ||
          ownedPropertyIds.has(v.propertyId)
        ) {
          addDeleteRef('visits', v.id);
        }
      });
      inquiries.forEach((i) => {
        if (
          userIdsToDelete.has(i.clientId) ||
          userIdsToDelete.has(i.ownerId) ||
          userIdsToDelete.has(i.agentId || '') ||
          ownedPropertyIds.has(i.propertyId)
        ) {
          addDeleteRef('inquiries', i.id);
        }
      });
      operations.forEach((o) => {
        if (
          userIdsToDelete.has(o.clientId) ||
          userIdsToDelete.has(o.ownerId) ||
          userIdsToDelete.has(o.agentId || '') ||
          ownedPropertyIds.has(o.propertyId)
        ) {
          addDeleteRef('operations', o.id);
        }
      });
      contracts.forEach((c) => {
        if (
          userIdsToDelete.has(c.clientId) ||
          userIdsToDelete.has(c.ownerId) ||
          userIdsToDelete.has(c.agentId || '') ||
          ownedPropertyIds.has(c.propertyId)
        ) {
          addDeleteRef('contracts', c.id);
        }
      });
      claims.forEach((cl) => {
        if (
          userIdsToDelete.has(cl.reporterId) ||
          (emailToDelete && cl.reporterEmail?.toLowerCase() === emailToDelete)
        ) {
          addDeleteRef('claims', cl.id);
        }
      });
      notifications.forEach((n) => {
        if (
          userIdsToDelete.has(n.userId) ||
          (n.targetPropertyId && ownedPropertyIds.has(n.targetPropertyId))
        ) {
          addDeleteRef('notifications', n.id);
        }
      });

      await Promise.all([
        collectByFields('comparisons', ['userId'], targetUserIds),
        collectByFields('visits', ['clientId', 'ownerId', 'agentId'], targetUserIds),
        collectByFields('inquiries', ['clientId', 'ownerId', 'agentId'], targetUserIds),
        collectByFields('operations', ['clientId', 'ownerId', 'agentId'], targetUserIds),
        collectByFields('contracts', ['clientId', 'ownerId', 'agentId'], targetUserIds),
        collectByFields('claims', ['reporterId'], targetUserIds),
        collectByFields('notifications', ['userId'], targetUserIds),
        ...(ownedPropIdList.length > 0
          ? [
              collectByFields('favorites', ['propertyId'], ownedPropIdList),
              collectByFields('comparisons', ['propertyId'], ownedPropIdList),
              collectByFields('visits', ['propertyId'], ownedPropIdList),
              collectByFields('inquiries', ['propertyId'], ownedPropIdList),
              collectByFields('operations', ['propertyId'], ownedPropIdList),
              collectByFields('contracts', ['propertyId'], ownedPropIdList),
            ]
          : []),
      ]);

      // 5. Ejecutar borrado y desasignaciones en lotes en Firestore
      const ops: Array<{ type: 'delete'; ref: ReturnType<typeof doc> } | { type: 'unassign'; prop: PropertyItem }> = [
        ...Array.from(deleteRefs.values()).map((ref) => ({ type: 'delete' as const, ref })),
        ...agentUnassignProps.map((prop) => ({ type: 'unassign' as const, prop })),
      ];

      const CHUNK_SIZE = 400;
      for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
        const batch = writeBatch(db);
        const slice = ops.slice(i, i + CHUNK_SIZE);
        for (const item of slice) {
          if (item.type === 'delete') {
            batch.delete(item.ref);
          } else {
            const p = item.prop;
            const isAssigned = userIdsToDelete.has(p.agentId || '');
            batch.update(doc(db, 'properties', p.id), {
              ...(isAssigned ? { agentId: '', agentName: '' } : {}),
              ...(userIdsToDelete.has(p.requestedAgentId || '')
                ? { requestedAgentId: '', requestedAgentName: '' }
                : {}),
              ...(isAssigned ? { agentAssignmentStatus: 'sin_agente' } : {}),
            });
          }
        }
        await batch.commit();
      }

      // 6. Actualizar estado local y cachés del dispositivo
      setUsers((prev) => {
        const next = prev.filter(
          (u) => !userIdsToDelete.has(u.uid) && u.email.toLowerCase() !== emailToDelete
        );
        saveCachedUsers(next);
        return next;
      });
      setProperties((prev) => {
        const next = prev
          .filter((p) => !ownedPropertyIds.has(p.id) && !userIdsToDelete.has(p.ownerId))
          .map((p) => {
            const isAssigned = userIdsToDelete.has(p.agentId || '');
            const isRequested = userIdsToDelete.has(p.requestedAgentId || '');
            if (!isAssigned && !isRequested) return p;
            return {
              ...p,
              ...(isAssigned ? { agentId: '', agentName: '', agentAssignmentStatus: 'sin_agente' as const } : {}),
              ...(isRequested ? { requestedAgentId: '', requestedAgentName: '' } : {}),
            };
          });
        saveCachedProperties(next);
        return next;
      });
      setAllFavorites((prev) =>
        prev.filter((f) => !userIdsToDelete.has(f.userId) && !ownedPropertyIds.has(f.propertyId))
      );
      setVisits((prev) =>
        prev.filter(
          (v) =>
            !userIdsToDelete.has(v.clientId) &&
            !userIdsToDelete.has(v.ownerId) &&
            !userIdsToDelete.has(v.agentId || '') &&
            !ownedPropertyIds.has(v.propertyId)
        )
      );
      setInquiries((prev) =>
        prev.filter(
          (i) =>
            !userIdsToDelete.has(i.clientId) &&
            !userIdsToDelete.has(i.ownerId) &&
            !userIdsToDelete.has(i.agentId || '') &&
            !ownedPropertyIds.has(i.propertyId)
        )
      );
      setOperations((prev) =>
        prev.filter(
          (o) =>
            !userIdsToDelete.has(o.clientId) &&
            !userIdsToDelete.has(o.ownerId) &&
            !userIdsToDelete.has(o.agentId || '') &&
            !ownedPropertyIds.has(o.propertyId)
        )
      );
      setContracts((prev) =>
        prev.filter(
          (c) =>
            !userIdsToDelete.has(c.clientId) &&
            !userIdsToDelete.has(c.ownerId) &&
            !userIdsToDelete.has(c.agentId || '') &&
            !ownedPropertyIds.has(c.propertyId)
        )
      );
      setClaims((prev) =>
        prev.filter(
          (cl) =>
            !userIdsToDelete.has(cl.reporterId) &&
            (!emailToDelete || cl.reporterEmail?.toLowerCase() !== emailToDelete)
        )
      );
      setNotifications((prev) =>
        prev.filter(
          (n) =>
            !userIdsToDelete.has(n.userId) &&
            !(n.targetPropertyId && ownedPropertyIds.has(n.targetPropertyId))
        )
      );
      setUserComparedIds([]);
      setSelectedProperty((prev) =>
        prev && (ownedPropertyIds.has(prev.id) || userIdsToDelete.has(prev.ownerId)) ? null : prev
      );

      try {
        localStorage.removeItem('clavehogar_active_session');
        targetUserIds.forEach((uid) => {
          localStorage.removeItem(`clavehogar_ai_chat_history_user_${uid}`);
          localStorage.removeItem(`clavehogar_ai_chat_criteria_user_${uid}`);
          localStorage.removeItem(`${COMPARE_USER_CACHE_PREFIX}${uid}`);
        });
        const rawAvatars = localStorage.getItem('clavehogar_user_avatars');
        if (rawAvatars) {
          const map = JSON.parse(rawAvatars) as Record<string, string>;
          targetUserIds.forEach((uid) => {
            delete map[uid];
          });
          localStorage.setItem('clavehogar_user_avatars', JSON.stringify(map));
        }
      } catch {
        // ignore
      }

      if (auth.currentUser && userIdsToDelete.has(auth.currentUser.uid)) {
        await auth.currentUser.delete().catch(() => {});
      }

      isDemoSessionRef.current = false;
      try {
        await signOut(auth);
      } catch {
        // ignore
      }
      setCurrentUser(null);
      setIsSideMenuOpen(false);
      setShowNotifDropdown(false);
      setActiveSection('catalogo');
      notify(
        'info',
        'Cuenta eliminada permanentemente',
        'Tu cuenta y todos tus registros fueron borrados de la base de datos.'
      );
      return true;
    } catch (err) {
      notify('error', 'Error al eliminar la cuenta', 'No se pudo completar la baja de tu cuenta.');
      handleFirestoreError(err, OperationType.DELETE, `app_users/${uidToDelete}`);
      return false;
    }
  };

  // ============================================================================
  // FIRESTORE CRUD OPERATIONS
  // ============================================================================
  const handleToggleFavorite = async (propertyId: string) => {
    if (!currentUser) {
      notify('info', 'Iniciá sesión para guardar favoritos', 'Ingresá con tu cuenta para guardar propiedades.');
      openAuthModal('login');
      return;
    }
    const isFav = favoriteIds.includes(propertyId);
    const favDocId = sanitizeId(`${currentUser.uid}_${propertyId}`);

    if (isFav) {
      setAllFavorites((prev) =>
        prev.filter((f) => !(f.userId === currentUser.uid && f.propertyId === propertyId))
      );
      try {
        await deleteDoc(doc(db, 'favorites', favDocId));
        notify('info', 'Eliminado de favoritos', 'La propiedad se quitó de tu lista de favoritos.');
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `favorites/${favDocId}`);
      }
    } else {
      setAllFavorites((prev) => [...prev, { userId: currentUser.uid, propertyId }]);
      try {
        await setDoc(doc(db, 'favorites', favDocId), {
          userId: currentUser.uid,
          propertyId,
          createdAtIso: new Date().toISOString(),
        });
        notify('success', 'Propiedad guardada en favoritos', 'Podés consultarla desde Mis Favoritos.');
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `favorites/${favDocId}`);
      }
    }
  };

  const handleToggleCompare = async (propertyId: string) => {
    const isCurrentlyCompared = comparedIds.includes(propertyId);

    if (!currentUser) {
      if (isCurrentlyCompared) {
        setGuestComparedIds((prev) => prev.filter((id) => id !== propertyId));
        notify('info', 'Quitada del comparador', 'Se retiró la propiedad de tu tabla comparativa.');
        return;
      }
      if (comparedIds.length >= 4) {
        notify('error', 'Límite de comparación alcanzado', 'Podés comparar hasta 4 propiedades en simultáneo.');
        return;
      }
      setGuestComparedIds((prev) => (prev.includes(propertyId) ? prev : [...prev, propertyId]));
      notify('success', 'Agregada al comparador', 'Abrí la sección Comparador para contrastar características.');
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      notify(
        'error',
        'Sin conexión a internet',
        'Necesitás conexión a internet para guardar o modificar tus comparaciones.'
      );
      return;
    }

    const uid = currentUser.uid;
    const compDocId = sanitizeId(`${uid}_${propertyId}`);

    if (isCurrentlyCompared) {
      const nextIds = userComparedIds.filter((id) => id !== propertyId);
      setUserComparedIds(nextIds);
      try {
        localStorage.setItem(`${COMPARE_USER_CACHE_PREFIX}${uid}`, JSON.stringify(nextIds));
      } catch {
        // ignore
      }
      try {
        await deleteDoc(doc(db, 'comparisons', compDocId));
        notify('info', 'Quitada del comparador', 'Se retiró la propiedad de tu tabla comparativa.');
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `comparisons/${compDocId}`);
      }
      return;
    }

    if (comparedIds.length >= 4) {
      notify('error', 'Límite de comparación alcanzado', 'Podés comparar hasta 4 propiedades en simultáneo.');
      return;
    }

    const nextIds = userComparedIds.includes(propertyId)
      ? userComparedIds
      : [...userComparedIds, propertyId];
    setUserComparedIds(nextIds);
    try {
      localStorage.setItem(`${COMPARE_USER_CACHE_PREFIX}${uid}`, JSON.stringify(nextIds));
    } catch {
      // ignore
    }
    try {
      await setDoc(doc(db, 'comparisons', compDocId), {
        userId: uid,
        propertyId,
        createdAtIso: new Date().toISOString(),
      });
      notify('success', 'Agregada al comparador', 'Abrí la sección Comparador para contrastar características.');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `comparisons/${compDocId}`);
    }
  };

  const handleClearCompare = async () => {
    if (!currentUser) {
      setGuestComparedIds([]);
      notify('info', 'Comparador limpiado', 'Se quitaron todas las propiedades del comparador.');
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      notify(
        'error',
        'Sin conexión a internet',
        'Necesitás conexión a internet para limpiar tus comparaciones guardadas.'
      );
      return;
    }

    const uid = currentUser.uid;
    const previousIds = [...userComparedIds];
    setUserComparedIds([]);
    try {
      localStorage.setItem(`${COMPARE_USER_CACHE_PREFIX}${uid}`, JSON.stringify([]));
    } catch {
      // ignore
    }

    try {
      const snap = await getDocs(
        query(collection(db, 'comparisons'), where('userId', '==', uid), limit(20))
      );
      const docIdsToDelete = new Set<string>(snap.docs.map((d) => d.id));
      previousIds.forEach((propId) => {
        docIdsToDelete.add(sanitizeId(`${uid}_${propId}`));
      });
      if (docIdsToDelete.size > 0) {
        const batch = writeBatch(db);
        docIdsToDelete.forEach((docId) => {
          batch.delete(doc(db, 'comparisons', docId));
        });
        await batch.commit();
      }
      notify('info', 'Comparador limpiado', 'Se quitaron todas las propiedades del comparador.');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `comparisons/${uid}`);
    }
  };

  const handleSaveProperty = async (
    data: Omit<PropertyItem, 'id' | 'ownerId' | 'ownerName' | 'publicationStatus' | 'createdAtIso'>,
    existingId?: string
  ) => {
    if (!currentUser) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      notify(
        'error',
        'Sin conexión a internet',
        'Conectate a internet para publicar o guardar cambios en una propiedad.'
      );
      return;
    }
    const isEdit = Boolean(existingId);
    if (!isEdit && currentUser.role === 'administrador') {
      notify(
        'error',
        'Función no permitida',
        'El administrador supervisa y modera publicaciones, no crea inmuebles a su nombre.'
      );
      return;
    }
    const propId = existingId ? sanitizeId(existingId) : sanitizeId(`prop_${Date.now()}`);
    const existingProp =
      properties.find((p) => p.id === propId || (existingId && p.id === existingId)) ||
      editingProperty;

    // Verificar permisos de edición: propietario dueño, agente confirmado a cargo, o administrador
    if (isEdit && existingProp) {
      if (isPropertyConcretada(existingProp, operations) && currentUser.role !== 'administrador') {
        notify(
          'error',
          'Acción no permitida',
          'No se permite realizar estas acciones porque la propiedad ya está concretada.'
        );
        return;
      }
      const isAuthorized = canUserEditProperty(existingProp, currentUser, users, operations);
      if (!isAuthorized) {
        notify(
          'error',
          'Sin permisos sobre esta publicación',
          'Solo el propietario titular o el agente confirmado a cargo pueden modificar este inmueble.'
        );
        return;
      }
    }

    // Las nuevas publicaciones de propietarios quedan pendientes de revisión del administrador.
    // Si es edición de una publicación ya aprobada, se mantiene aprobada para reflejar los cambios en el catálogo de inmediato.
    const publicationStatus: PublicationStatus = isEdit
      ? existingProp?.publicationStatus === 'rechazada' || existingProp?.publicationStatus === 'suspendida'
        ? 'pendiente'
        : existingProp?.publicationStatus || 'aprobada'
      : currentUser.role === 'administrador'
      ? 'aprobada'
      : 'pendiente';

    const newProp: PropertyItem = {
      ...data,
      id: propId,
      ownerId: existingProp?.ownerId || (editingProperty?.ownerId ?? currentUser.uid),
      ownerName: existingProp?.ownerName || (editingProperty?.ownerName ?? currentUser.displayName),
      agentId: data.agentId !== undefined ? data.agentId : (existingProp?.agentId || (editingProperty?.agentId ?? '')),
      agentName: data.agentName !== undefined ? data.agentName : (existingProp?.agentName || (editingProperty?.agentName ?? '')),
      managementMode: data.managementMode || existingProp?.managementMode || 'directa',
      agentRequestType: data.agentRequestType || existingProp?.agentRequestType || 'ninguna',
      agentAssignmentStatus:
        data.agentAssignmentStatus || existingProp?.agentAssignmentStatus || 'sin_agente',
      requestedAgentId: data.requestedAgentId !== undefined ? data.requestedAgentId : (existingProp?.requestedAgentId || ''),
      requestedAgentName: data.requestedAgentName !== undefined ? data.requestedAgentName : (existingProp?.requestedAgentName || ''),
      agentRejectionReason: data.agentRejectionReason !== undefined ? data.agentRejectionReason : (existingProp?.agentRejectionReason || ''),
      publicationStatus,
      rejectionReason: publicationStatus === 'pendiente' ? '' : existingProp?.rejectionReason || '',
      createdAtIso: existingProp?.createdAtIso || (editingProperty?.createdAtIso ?? new Date().toISOString()),
    };

    try {
      await setDoc(doc(db, 'properties', propId), newProp);
      // Actualizar estado deduplicando por id para que NUNCA aparezca duplicada y se actualice al instante en el catálogo y en Mi Espacio
      setProperties((prev) =>
        prev.some((p) => p.id === propId || (existingId && p.id === existingId))
          ? prev.map((p) => (p.id === propId || (existingId && p.id === existingId) ? newProp : p))
          : [newProp, ...prev]
      );
      if (selectedProperty && (selectedProperty.id === propId || selectedProperty.id === existingId)) {
        setSelectedProperty(newProp);
      }

      // Si el usuario actual es cliente y publicó una propiedad, pasa a tener funciones de propietario
      if (currentUser.role === 'cliente' && !currentUser.isAlsoOwner) {
        const updatedUser: UserProfile = { ...currentUser, isAlsoOwner: true };
        setCurrentUser(updatedUser);
        setUsers((prev) => {
          const next = prev.map((u) => (u.uid === updatedUser.uid ? updatedUser : u));
          saveCachedUsers(next);
          return next;
        });
        setDoc(doc(db, 'app_users', currentUser.uid), { isAlsoOwner: true }, { merge: true }).catch(() => {});
      }

      // Notificaciones según solicitud de agente y moderación
      const adminUser =
        users.find((u) => u.email.toLowerCase() === DEMO_ROLE_EMAILS.administrador) ||
        INITIAL_USERS.find((u) => u.role === 'administrador');

      if (!isEdit && publicationStatus === 'pendiente') {
        await pushUserNotification(
          newProp.ownerId,
          'Publicación enviada a revisión',
          `Tu propiedad "${newProp.title}" fue registrada en "Mis propiedades" y está pendiente de aprobación del administrador.`,
          'info'
        );
        if (adminUser) {
          await pushUserNotification(
            adminUser.uid,
            'Nueva propiedad pendiente de revisión',
            `${newProp.ownerName} publicó "${newProp.title}" y aguarda tu aprobación.`,
            'info'
          );
        }
      }

      if (
        isEdit &&
        existingProp &&
        publicationStatus === 'pendiente' &&
        existingProp.publicationStatus !== 'pendiente' &&
        adminUser
      ) {
        await pushUserNotification(
          adminUser.uid,
          'Publicación corregida para revisión',
          `${newProp.ownerName} actualizó "${newProp.title}" y la envió nuevamente a revisión.`,
          'info'
        );
      }

      if (
        newProp.agentAssignmentStatus === 'pendiente_agente' &&
        newProp.requestedAgentId &&
        (!existingProp || existingProp.requestedAgentId !== newProp.requestedAgentId)
      ) {
        await pushUserNotification(
          newProp.requestedAgentId,
          'Nueva solicitud de gestión de propiedad',
          `${newProp.ownerName} te eligió como agente para gestionar "${newProp.title}". Ingresá a tu panel para aceptar o rechazar la solicitud.`,
          'info'
        );
      } else if (
        newProp.agentAssignmentStatus === 'pendiente_admin' &&
        (!existingProp || existingProp.agentAssignmentStatus !== 'pendiente_admin') &&
        adminUser
      ) {
        await pushUserNotification(
          adminUser.uid,
          'Solicitud de asignación de agente',
          `${newProp.ownerName} solicitó que le asignes un agente inmobiliario para "${newProp.title}".`,
          'info'
        );
      }

      notify(
        'success',
        isEdit
          ? 'Propiedad actualizada correctamente'
          : publicationStatus === 'pendiente'
          ? 'Propiedad registrada (Pendiente de revisión)'
          : 'Propiedad publicada correctamente',
        isEdit
          ? `Los cambios en "${newProp.title}" se guardaron en Firestore.`
          : `El inmueble "${newProp.title}" se guardó en "Mis propiedades" y quedó pendiente de aprobación del administrador.`
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo guardar la propiedad en Firestore.');
      handleFirestoreError(err, OperationType.WRITE, `properties/${propId}`);
    }
  };

  const handleDeleteProperty = async (propertyId: string) => {
    const target = properties.find((p) => p.id === propertyId);
    if (!currentUser || !target) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      notify(
        'error',
        'Sin conexión a internet',
        'Necesitás conexión a internet para eliminar una propiedad.'
      );
      return;
    }
    if (isPropertyConcretada(target, operations) && currentUser.role !== 'administrador') {
      notify(
        'error',
        'Acción no permitida',
        'No se permite realizar estas acciones porque la propiedad ya está concretada.'
      );
      return;
    }
    const canDelete = currentUser.role !== 'administrador' && isUserOwnerOfProperty(target, currentUser, users);
    if (!canDelete) {
      notify('error', 'Sin permisos', 'Solo el propietario titular puede eliminar esta publicación.');
      return;
    }
    setPropertyToDelete(target);
  };

  const handleConfirmDeleteProperty = async () => {
    if (!propertyToDelete || !currentUser) return;
    if (currentUser.role === 'administrador' || !isUserOwnerOfProperty(propertyToDelete, currentUser, users)) return;
    const propertyId = propertyToDelete.id;
    const title = propertyToDelete.title;
    setIsDeletingProperty(true);

    try {
      await deleteDoc(doc(db, 'properties', propertyId));
      const staleComparisons = await getDocs(
        query(collection(db, 'comparisons'), where('propertyId', '==', propertyId))
      ).catch(() => null);
      if (staleComparisons && !staleComparisons.empty) {
        const batch = writeBatch(db);
        staleComparisons.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit().catch(() => {});
      }
      setProperties((prev) => prev.filter((p) => p.id !== propertyId));
      setUserComparedIds((prev) => prev.filter((id) => id !== propertyId));
      setGuestComparedIds((prev) => prev.filter((id) => id !== propertyId));
      if (selectedProperty?.id === propertyId) {
        setSelectedProperty(null);
      }
      setPropertyToDelete(null);
      notify(
        'success',
        'Propiedad eliminada correctamente',
        `La publicación "${title}" fue eliminada de la base de datos Firestore.`
      );
    } catch (err) {
      notify('error', 'Error al eliminar la propiedad', 'No se pudo eliminar el documento de Firestore.');
      handleFirestoreError(err, OperationType.DELETE, `properties/${propertyId}`);
    } finally {
      setIsDeletingProperty(false);
    }
  };

  const handleUpdateAvailability = async (propertyId: string, availability: AvailabilityStatus) => {
    const target = properties.find((p) => p.id === propertyId);
    if (!currentUser || !target) return;
    if (isPropertyConcretada(target, operations) && currentUser.role !== 'administrador') {
      notify(
        'error',
        'Acción no permitida',
        'No se permite realizar estas acciones porque la propiedad ya está concretada.'
      );
      return;
    }
    const canModify = canUserEditProperty(target, currentUser, users, operations);
    if (!canModify) {
      notify('error', 'Sin permisos', 'No tenés permisos para modificar esta propiedad.');
      return;
    }

    try {
      await updateDoc(doc(db, 'properties', propertyId), { availability });
      setProperties((prev) =>
        prev.map((p) => (p.id === propertyId ? { ...p, availability } : p))
      );
      notify('success', 'Disponibilidad actualizada', `El estado del inmueble cambió a "${availability.toUpperCase()}".`);
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo actualizar la disponibilidad.');
      handleFirestoreError(err, OperationType.UPDATE, `properties/${propertyId}`);
    }
  };

  /**
   * Flujo del Propietario para elegir modalidad de gestión o solicitar agente:
   * - 'directa': Propietario independiente (sin agente)
   * - 'elegir_agente': El propietario elige un agente disponible -> queda 'pendiente_agente' hasta que el agente acepte o el admin confirme
   * - 'asignacion_admin': El propietario pide "Que me asignen uno" -> queda 'pendiente_admin' hasta que el admin le asigne uno
   */
  const handleOwnerRequestAgent = async (
    propertyId: string,
    mode: 'directa' | 'elegir_agente' | 'asignacion_admin',
    chosenAgent?: UserProfile
  ) => {
    const target = properties.find((p) => p.id === propertyId);
    if (!currentUser || !target) return;
    const isOwner = isUserOwnerOfProperty(target, currentUser, users);
    if (currentUser.role !== 'administrador' && !isOwner) {
      notify('error', 'Sin permisos', 'Solo el propietario titular o el administrador pueden cambiar la modalidad de gestión.');
      return;
    }

    const adminUser =
      users.find((u) => u.email.toLowerCase() === DEMO_ROLE_EMAILS.administrador) ||
      INITIAL_USERS.find((u) => u.role === 'administrador');

    let patch: Partial<PropertyItem>;
    if (mode === 'directa') {
      patch = {
        managementMode: 'directa',
        agentRequestType: 'ninguna',
        agentAssignmentStatus: 'sin_agente',
        agentId: '',
        agentName: '',
        requestedAgentId: '',
        requestedAgentName: '',
        agentRejectionReason: '',
      };
    } else if (mode === 'elegir_agente' && chosenAgent) {
      patch = {
        managementMode: 'con_agente',
        agentRequestType: 'elegir_agente',
        agentAssignmentStatus: 'pendiente_agente',
        agentId: '',
        agentName: '',
        requestedAgentId: chosenAgent.uid,
        requestedAgentName: chosenAgent.displayName,
        agentRejectionReason: '',
      };
    } else {
      patch = {
        managementMode: 'con_agente',
        agentRequestType: 'asignacion_admin',
        agentAssignmentStatus: 'pendiente_admin',
        agentId: '',
        agentName: '',
        requestedAgentId: '',
        requestedAgentName: '',
        agentRejectionReason: '',
      };
    }

    try {
      await updateDoc(doc(db, 'properties', propertyId), patch);
      setProperties((prev) =>
        prev.map((p) => (p.id === propertyId ? { ...p, ...patch } : p))
      );

      if (mode === 'directa') {
        notify(
          'info',
          'Modalidad: Propietario Independiente',
          'Ahora administrás esta propiedad y sus consultas directamente por tu cuenta.'
        );
      } else if (mode === 'elegir_agente' && chosenAgent) {
        await pushUserNotification(
          chosenAgent.uid,
          'Nueva solicitud de propietario',
          `${target.ownerName} te seleccionó para gestionar "${target.title}". Ingresá a tu cartera para aceptar o rechazar la solicitud.`,
          'info'
        );
        if (adminUser) {
          await pushUserNotification(
            adminUser.uid,
            'Solicitud de agente pendiente de confirmación',
            `${target.ownerName} solicitó al agente ${chosenAgent.displayName} para "${target.title}".`,
            'info'
          );
        }
        notify(
          'success',
          'Solicitud enviada al agente',
          `Elegiste a ${chosenAgent.displayName}. La solicitud queda pendiente hasta que el agente la acepte o el administrador confirme la asignación.`
        );
      } else if (mode === 'asignacion_admin') {
        if (adminUser) {
          await pushUserNotification(
            adminUser.uid,
            'Propietario solicita asignación de agente',
            `${target.ownerName} pidió que le asignes un agente inmobiliario para "${target.title}".`,
            'info'
          );
        }
        notify(
          'success',
          'Solicitud enviada al Administrador',
          'Tu solicitud quedó pendiente hasta que el administrador te asigne un agente inmobiliario.'
        );
      }
    } catch (err) {
      notify('error', 'Error al actualizar solicitud', 'No se pudo actualizar la solicitud de agente.');
      handleFirestoreError(err, OperationType.UPDATE, `properties/${propertyId}`);
    }
  };

  /**
   * El agente elegido acepta o rechaza la solicitud del propietario
   */
  const handleAgentRespondAssignment = async (
    propertyId: string,
    accept: boolean,
    reason?: string
  ) => {
    const target = properties.find((p) => p.id === propertyId);
    if (!currentUser || !target) return;
    const isAssignedAgent =
      currentUser.role === 'agente' &&
      (target.requestedAgentId === currentUser.uid ||
        target.agentId === currentUser.uid ||
        isUserAssignedAgentOfProperty(target, currentUser, users));
    if (!isAssignedAgent && currentUser.role !== 'administrador') {
      notify('error', 'Sin permisos', 'Esta solicitud no corresponde a tu perfil de agente.');
      return;
    }

    const patch: Partial<PropertyItem> = accept
      ? {
          managementMode: 'con_agente',
          agentAssignmentStatus: 'asignado',
          agentId: currentUser.uid,
          agentName: currentUser.displayName,
          agentRejectionReason: '',
        }
      : {
          agentAssignmentStatus: 'rechazado',
          agentId: '',
          agentName: '',
          agentRejectionReason:
            reason || 'El agente seleccionado no cuenta con disponibilidad en este momento.',
        };

    try {
      await updateDoc(doc(db, 'properties', propertyId), patch);
      setProperties((prev) =>
        prev.map((p) => (p.id === propertyId ? { ...p, ...patch } : p))
      );

      if (accept) {
        await pushUserNotification(
          target.ownerId,
          'Agente inmobiliario confirmado',
          `${currentUser.displayName} aceptó tu solicitud y ya está gestionando "${target.title}".`,
          'success'
        );
        notify(
          'success',
          'Asignación aceptada',
          `La propiedad "${target.title}" ya forma parte de las propiedades a tu cargo.`
        );
      } else {
        await pushUserNotification(
          target.ownerId,
          'Solicitud de agente rechazada / Sin disponibilidad',
          `${currentUser.displayName} no puede tomar la gestión de "${target.title}" (${patch.agentRejectionReason}). Podés elegir otro agente o pedir que el administrador te asigne uno.`,
          'warning'
        );
        notify(
          'info',
          'Solicitud rechazada',
          'Se notificó al propietario para que pueda elegir otro agente o pedir asignación al administrador.'
        );
      }
    } catch (err) {
      notify('error', 'Error al procesar solicitud', 'No se pudo responder la solicitud.');
      handleFirestoreError(err, OperationType.UPDATE, `properties/${propertyId}`);
    }
  };

  /**
   * El Administrador confirma o asigna un agente inmobiliario a la propiedad
   */
  const handleAdminConfirmAgentAssignment = async (
    propertyId: string,
    agentId: string,
    agentName: string
  ) => {
    const target = properties.find((p) => p.id === propertyId);
    if (!currentUser || currentUser.role !== 'administrador' || !target) return;

    const patch: Partial<PropertyItem> = {
      managementMode: 'con_agente',
      agentAssignmentStatus: 'asignado',
      agentId,
      agentName,
      requestedAgentId: agentId,
      requestedAgentName: agentName,
      agentRejectionReason: '',
    };

    try {
      await updateDoc(doc(db, 'properties', propertyId), patch);
      setProperties((prev) =>
        prev.map((p) => (p.id === propertyId ? { ...p, ...patch } : p))
      );

      await pushUserNotification(
        target.ownerId,
        'Agente inmobiliario asignado',
        `El administrador confirmó a ${agentName} como agente a cargo de "${target.title}". Podés consultar sus datos en "Mis propiedades".`,
        'success'
      );
      await pushUserNotification(
        agentId,
        'Nueva propiedad asignada a tu cartera',
        `El administrador te asignó la gestión de "${target.title}" (Propietario: ${target.ownerName}).`,
        'info'
      );

      notify(
        'success',
        'Agente confirmado y asignado',
        `${agentName} ya tiene la propiedad en su panel y puede gestionarla.`
      );
    } catch (err) {
      notify('error', 'Error al asignar agente', 'No se pudo asignar el agente.');
      handleFirestoreError(err, OperationType.UPDATE, `properties/${propertyId}`);
    }
  };

  const handleModerateProperty = async (
    propertyId: string,
    publicationStatus: PublicationStatus,
    rejectionReason?: string
  ) => {
    if (currentUser?.role !== 'administrador') return;
    if (publicationStatus === 'rechazada' && !rejectionReason?.trim()) {
      notify('error', 'Falta el motivo', 'Escribí el motivo antes de rechazar la publicación.');
      return;
    }
    const target = properties.find((p) => p.id === propertyId);
    const reason = rejectionReason?.trim() || '';
    try {
      await updateDoc(doc(db, 'properties', propertyId), {
        publicationStatus,
        rejectionReason: reason,
      });
      setProperties((prev) =>
        prev.map((p) =>
          p.id === propertyId
            ? { ...p, publicationStatus, rejectionReason: reason }
            : p
        )
      );
      if (target) {
        await pushUserNotification(
          target.ownerId,
          publicationStatus === 'aprobada'
            ? 'Publicación aprobada'
            : 'Publicación rechazada',
          publicationStatus === 'aprobada'
            ? `Tu propiedad "${target.title}" fue aprobada y está visible en el catálogo público.`
            : `Tu propiedad "${target.title}" fue rechazada. Motivo: ${reason}`,
          publicationStatus === 'aprobada' ? 'success' : 'warning'
        );
        if (target.agentId && target.agentId !== target.ownerId) {
          await pushUserNotification(
            target.agentId,
            publicationStatus === 'aprobada'
              ? 'Publicación aprobada'
              : 'Publicación rechazada',
            publicationStatus === 'aprobada'
              ? `La propiedad "${target.title}" fue aprobada.`
              : `La propiedad "${target.title}" fue rechazada. Motivo: ${reason}`,
            publicationStatus === 'aprobada' ? 'success' : 'warning'
          );
        }
      }
      notify(
        'success',
        publicationStatus === 'aprobada'
          ? 'Publicación aprobada correctamente'
          : 'Publicación rechazada',
        'El estado de moderación se actualizó en Firestore.'
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo moderar la publicación.');
      handleFirestoreError(err, OperationType.UPDATE, `properties/${propertyId}`);
    }
  };

  const handleRequestVisit = async (
    property: PropertyItem,
    date: string,
    timeSlot: string,
    notes: string
  ) => {
    if (!currentUser) return;
    if (isPropertyConcretada(property, operations)) {
      notify(
        'error',
        'Acción no permitida',
        'No se permite realizar estas acciones porque la propiedad ya está concretada.'
      );
      return;
    }
    const minDate = getMinVisitDate();
    if (date < minDate) {
      notify(
        'error',
        'Fecha no permitida para visita',
        'Las visitas deben programarse con al menos 24 horas de anticipación (a partir de mañana).'
      );
      return;
    }
    const visitId = sanitizeId(`vis_${Date.now()}`);
    const confirmedAgentId = isAgentConfirmedOnProperty(property) ? property.agentId || '' : '';

    const newVisit: VisitItem = {
      id: visitId,
      propertyId: property.id,
      propertyTitle: property.title,
      clientId: currentUser.uid,
      clientName: currentUser.displayName,
      ownerId: property.ownerId,
      agentId: confirmedAgentId,
      date,
      timeSlot,
      status: 'pendiente',
      notes: notes || 'Solicitud de visita presencial.',
      createdAtIso: new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, 'visits', visitId), newVisit);
      setVisits((prev) =>
        prev.some((v) => v.id === visitId) ? prev : [newVisit, ...prev]
      );
      await pushUserNotification(
        currentUser.uid,
        'Reserva de visita enviada',
        `Solicitaste visitar "${property.title}" el ${date} (${timeSlot}).`,
        'info'
      );
      await pushUserNotification(
        property.ownerId,
        'Nueva solicitud de visita',
        `${currentUser.displayName} solicitó visitar "${property.title}" el ${date} (${timeSlot}).`,
        'info'
      );
      if (confirmedAgentId) {
        await pushUserNotification(
          confirmedAgentId,
          'Nueva solicitud de visita a propiedad a tu cargo',
          `${currentUser.displayName} solicitó visitar "${property.title}" el ${date} (${timeSlot}).`,
          'info'
        );
      }
      notify(
        'success',
        'Reserva realizada correctamente',
        `Tu solicitud de visita para el ${date} (${timeSlot}) fue registrada.`
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo registrar la visita.');
      handleFirestoreError(err, OperationType.CREATE, `visits/${visitId}`);
    }
  };

  const handleUpdateVisit = async (
    visitId: string,
    status: VisitStatus,
    newDate?: string,
    newSlot?: string,
    notes?: string
  ) => {
    const existing = visits.find((v) => v.id === visitId);
    if (!existing) return;

    const targetProp = properties.find((p) => p.id === existing.propertyId);
    if (
      targetProp &&
      isPropertyConcretada(targetProp, operations) &&
      currentUser?.role !== 'administrador'
    ) {
      notify(
        'error',
        'Acción no permitida',
        'No se permite realizar estas acciones porque la propiedad ya está concretada.'
      );
      return;
    }

    const updated: VisitItem = {
      ...existing,
      status,
      date: newDate || existing.date,
      timeSlot: newSlot || existing.timeSlot,
      notes: notes ? truncateText(notes, SCHEMA_LIMITS.VISIT_NOTES_MAX) : existing.notes,
    };

    try {
      await setDoc(doc(db, 'visits', visitId), updated);
      setVisits((prev) => prev.map((v) => (v.id === visitId ? updated : v)));

      const statusLabel =
        status === 'confirmada'
          ? 'confirmada'
          : status === 'reprogramada'
          ? `reprogramada para el ${updated.date} (${updated.timeSlot})`
          : status === 'rechazada'
          ? 'rechazada'
          : status;

      await pushUserNotification(
        existing.clientId,
        `Visita ${status.toUpperCase()} — ${existing.propertyTitle}`,
        `El estado de tu reserva de visita fue actualizado a: ${statusLabel}.`,
        status === 'confirmada' ? 'success' : status === 'rechazada' ? 'warning' : 'info'
      );

      notify(
        'success',
        status === 'confirmada'
          ? 'Reserva confirmada correctamente'
          : status === 'rechazada'
          ? 'Reserva rechazada'
          : 'Estado de visita actualizado',
        `Se actualizaron los datos de la visita.`
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo actualizar la visita.');
      handleFirestoreError(err, OperationType.UPDATE, `visits/${visitId}`);
    }
  };

  const handleSendChatMessage = async (
    property: PropertyItem,
    messageText: string,
    existingInquiryId?: string
  ) => {
    if (!currentUser) return;
    const nowDisplay = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const newMsg: ChatMessage = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      senderId: currentUser.uid,
      senderName: currentUser.displayName,
      senderRole: currentUser.role,
      text: truncateText(messageText, SCHEMA_LIMITS.INQUIRY_MAX),
      timestamp: nowDisplay,
    };

    const targetInquiry = existingInquiryId
      ? inquiries.find((i) => i.id === existingInquiryId)
      : inquiries.find(
          (i) => i.propertyId === property.id && i.clientId === currentUser.uid
        );

    if (!targetInquiry && isPropertySoldConcretada(property, operations)) {
      notify(
        'error',
        'Acción no permitida',
        'No se permite realizar estas acciones porque la propiedad ya está concretada.'
      );
      return;
    }

    if (targetInquiry) {
      const updatedMessages = [...(targetInquiry.messages || []), newMsg];
      const isClientSender = currentUser.uid === targetInquiry.clientId;
      const updatedInquiry: InquiryItem = {
        ...targetInquiry,
        reply: !isClientSender ? newMsg.text : targetInquiry.reply,
        messages: updatedMessages,
        status: !isClientSender ? 'respondida' : 'pendiente',
        updatedAtIso: new Date().toISOString(),
      };

      try {
        await setDoc(doc(db, 'inquiries', targetInquiry.id), updatedInquiry);
        setInquiries((prev) =>
          prev.map((i) => (i.id === targetInquiry.id ? updatedInquiry : i))
        );

        if (!isClientSender) {
          await pushUserNotification(
            targetInquiry.clientId,
            `Nueva respuesta sobre ${property.title}`,
            `${currentUser.displayName} respondió en tu conversación: "${truncateText(newMsg.text, 80)}"`,
            'info'
          );
        } else {
          await pushUserNotification(
            targetInquiry.ownerId,
            `Nuevo mensaje de ${currentUser.displayName}`,
            `Consulta en "${property.title}": "${truncateText(newMsg.text, 80)}"`,
            'info'
          );
          if (targetInquiry.agentId && targetInquiry.agentId.trim()) {
            await pushUserNotification(
              targetInquiry.agentId,
              `Nuevo mensaje de ${currentUser.displayName}`,
              `Consulta en "${property.title}": "${truncateText(newMsg.text, 80)}"`,
              'info'
            );
          }
        }
        notify('success', 'Mensaje enviado correctamente', 'Tu mensaje se agregó a la conversación.');
      } catch (err) {
        notify('error', 'Error al guardar los datos', 'No se pudo enviar el mensaje.');
        handleFirestoreError(err, OperationType.UPDATE, `inquiries/${targetInquiry.id}`);
      }
    } else {
      const inqId = sanitizeId(`inq_${Date.now()}`);
      const hasConfirmedAgent = isAgentConfirmedOnProperty(property);
      const newInquiry: InquiryItem = {
        id: inqId,
        propertyId: property.id,
        propertyTitle: property.title,
        clientId: currentUser.uid,
        clientName: currentUser.displayName,
        ownerId: property.ownerId,
        ownerName: property.ownerName,
        agentId: hasConfirmedAgent ? property.agentId || '' : '',
        agentName: hasConfirmedAgent ? property.agentName || '' : '',
        question: newMsg.text,
        reply: '',
        messages: [newMsg],
        status: 'pendiente',
        createdAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      };

      try {
        await setDoc(doc(db, 'inquiries', inqId), newInquiry);
        setInquiries((prev) =>
          prev.some((i) => i.id === inqId) ? prev : [newInquiry, ...prev]
        );
        await pushUserNotification(
          property.ownerId,
          `Nueva consulta sobre ${property.title}`,
          `${currentUser.displayName}: "${truncateText(newMsg.text, 80)}"`,
          'info'
        );
        if (hasConfirmedAgent && property.agentId) {
          await pushUserNotification(
            property.agentId,
            `Nueva consulta sobre ${property.title}`,
            `${currentUser.displayName}: "${truncateText(newMsg.text, 80)}"`,
            'info'
          );
        }
        notify(
          'success',
          'Consulta enviada correctamente',
          hasConfirmedAgent
            ? `Se inició el chat con el agente asignado (${property.agentName}) y el propietario.`
            : `Se inició el chat directo con el propietario (${property.ownerName}).`
        );
      } catch (err) {
        notify('error', 'Error al guardar los datos', 'No se pudo crear la consulta.');
        handleFirestoreError(err, OperationType.CREATE, `inquiries/${inqId}`);
      }
    }
  };

  const handleRequestOperation = async (
    property: PropertyItem,
    operationType: OperationTypeChoice,
    offeredAmount: number,
    message: string,
    extraData?: {
      currency?: 'USD' | 'ARS';
      guaranteeType?: string;
      desiredTerm?: string;
      declaredIncome?: string;
      paymentMethod?: string;
      conditions?: string;
    }
  ) => {
    if (!currentUser) return;
    if (isPropertyConcretada(property, operations)) {
      notify(
        'error',
        'Acción no permitida',
        'No se permite realizar estas acciones porque la propiedad ya está concretada.'
      );
      return;
    }
    const opId = sanitizeId(`op_${Date.now()}`);
    const confirmedAgentId = isAgentConfirmedOnProperty(property) ? property.agentId || '' : '';
    const currency = extraData?.currency || property.currency || 'USD';

    const newOp: OperationItem = {
      id: opId,
      propertyId: property.id,
      propertyTitle: property.title,
      operationType,
      offeredAmount,
      currency,
      clientId: currentUser.uid,
      clientName: currentUser.displayName,
      ownerId: property.ownerId,
      agentId: confirmedAgentId || '',
      status: 'pendiente',
      message: message || extraData?.conditions || 'Propuesta enviada',
      guaranteeType: extraData?.guaranteeType || '',
      desiredTerm: extraData?.desiredTerm || '',
      declaredIncome: extraData?.declaredIncome || '',
      paymentMethod: extraData?.paymentMethod || '',
      conditions: extraData?.conditions || '',
      publishedPriceReference: property.price || 0,
      createdAtIso: new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, 'operations', opId), newOp);
      setOperations((prev) =>
        prev.some((o) => o.id === opId) ? prev : [newOp, ...prev]
      );
      await pushUserNotification(
        property.ownerId,
        `Nueva propuesta de ${operationType} — ${property.title}`,
        `${currentUser.displayName} presentó una propuesta por ${currency} ${offeredAmount.toLocaleString()}.`,
        'info'
      );
      if (confirmedAgentId) {
        await pushUserNotification(
          confirmedAgentId,
          `Nueva propuesta de ${operationType} — ${property.title}`,
          `${currentUser.displayName} presentó una propuesta por ${currency} ${offeredAmount.toLocaleString()}.`,
          'info'
        );
      }
      notify(
        'success',
        'Propuesta enviada correctamente',
        `Tu propuesta de ${operationType} por ${currency} ${offeredAmount.toLocaleString()} fue registrada.`
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo registrar la propuesta.');
      handleFirestoreError(err, OperationType.CREATE, `operations/${opId}`);
    }
  };

  const handleCounterOffer = async (
    operationId: string,
    counterData: CounterOfferItem
  ) => {
    const existing = operations.find((o) => o.id === operationId);
    if (!existing) return;

    const targetProp = properties.find((p) => p.id === existing.propertyId);
    if (
      targetProp &&
      isPropertyConcretada(targetProp, operations) &&
      currentUser?.role !== 'administrador'
    ) {
      notify(
        'error',
        'Acción no permitida',
        'No se permite realizar estas acciones porque la propiedad ya está concretada.'
      );
      return;
    }

    const updated: OperationItem = {
      ...existing,
      status: 'en_negociacion',
      counterOffer: counterData,
    };

    try {
      await setDoc(doc(db, 'operations', operationId), updated);
      setOperations((prev) => prev.map((o) => (o.id === operationId ? updated : o)));

      await pushUserNotification(
        existing.clientId,
        `Nueva contrapropuesta — ${existing.propertyTitle}`,
        `Se propusieron nuevos términos: ${counterData.currency} ${counterData.amount.toLocaleString()}.`,
        'info'
      );

      notify(
        'success',
        'Contrapropuesta enviada',
        'Se enviaron los nuevos términos al cliente.'
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo registrar la contrapropuesta.');
      handleFirestoreError(err, OperationType.UPDATE, `operations/${operationId}`);
    }
  };

  const handleConfirmContract = async (
    operationId: string,
    contractDataPayload: Omit<ContractItem, 'id' | 'createdAtIso'>
  ) => {
    const existingOp = operations.find((o) => o.id === operationId);
    if (!existingOp) return;

    const contractId = sanitizeId(`ctr_${Date.now()}`);
    const newContract: ContractItem = {
      ...contractDataPayload,
      id: contractId,
      createdAtIso: new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, 'contracts', contractId), newContract);
      setContracts((prev) => [newContract, ...prev.filter((c) => c.id !== contractId)]);

      const updatedOp: OperationItem = {
        ...existingOp,
        status: 'concretada',
        contractCode: contractDataPayload.contractCode,
        contractTerms: contractDataPayload.contractTerms,
        contractStartDate: contractDataPayload.startDate,
        contractEndDate: contractDataPayload.endDate,
      };
      await setDoc(doc(db, 'operations', operationId), updatedOp);
      setOperations((prev) => prev.map((o) => (o.id === operationId ? updatedOp : o)));

      const newAvailability: AvailabilityStatus =
        existingOp.operationType === 'alquiler' ? 'alquilada' : 'vendida';
      await handleUpdateAvailability(existingOp.propertyId, newAvailability);

      await pushUserNotification(
        existingOp.clientId,
        `¡Operación Concretada! — ${existingOp.propertyTitle}`,
        `Se registró el contrato #${contractDataPayload.contractCode} por ${contractDataPayload.finalCurrency} ${contractDataPayload.finalPrice.toLocaleString()}.`,
        'success'
      );
      await pushUserNotification(
        existingOp.ownerId,
        `Contrato Registrado — ${existingOp.propertyTitle}`,
        `Operación concretada con éxito. Código de contrato: ${contractDataPayload.contractCode}.`,
        'success'
      );
      if (existingOp.agentId) {
        await pushUserNotification(
          existingOp.agentId,
          `Contrato Registrado — ${existingOp.propertyTitle}`,
          `Operación concretada con éxito. Código de contrato: ${contractDataPayload.contractCode}.`,
          'success'
        );
      }

      notify(
        'success',
        'Contrato registrado y operación concretada',
        `Se guardó el contrato #${contractDataPayload.contractCode} y la propiedad quedó marcada como ${newAvailability}.`
      );
    } catch (err) {
      notify('error', 'Error al concretar operación', 'No se pudo registrar el contrato.');
      handleFirestoreError(err, OperationType.CREATE, `contracts/${contractId}`);
    }
  };

  const handleUpdateOperation = async (
    operationId: string,
    status: DealStatus,
    contractData?: {
      contractCode: string;
      contractTerms: string;
      contractStartDate: string;
      contractEndDate: string;
    }
  ) => {
    const existing = operations.find((o) => o.id === operationId);
    if (!existing) return;

    const targetProp = properties.find((p) => p.id === existing.propertyId);
    if (
      targetProp &&
      existing.status !== 'concretada' &&
      isPropertyConcretada(targetProp, operations) &&
      currentUser?.role !== 'administrador'
    ) {
      notify(
        'error',
        'Acción no permitida',
        'No se permite realizar estas acciones porque la propiedad ya está concretada.'
      );
      return;
    }

    const updated: OperationItem = {
      ...existing,
      status,
      ...(contractData || {}),
    };

    try {
      await setDoc(doc(db, 'operations', operationId), updated);
      setOperations((prev) => prev.map((o) => (o.id === operationId ? updated : o)));

      if (status === 'concretada') {
        await handleUpdateAvailability(
          existing.propertyId,
          existing.operationType === 'alquiler' ? 'alquilada' : 'vendida'
        );
      }

      await pushUserNotification(
        existing.clientId,
        `Solicitud ${status.toUpperCase()} — ${existing.propertyTitle}`,
        status === 'aceptada'
          ? `Tu propuesta para "${existing.propertyTitle}" fue ACEPTADA.`
          : status === 'rechazada'
          ? `Tu propuesta para "${existing.propertyTitle}" fue RECHAZADA.`
          : `Tu operación cambió al estado: ${status.toUpperCase()}.`,
        status === 'aceptada' || status === 'concretada'
          ? 'success'
          : status === 'rechazada'
          ? 'warning'
          : 'info'
      );

      notify(
        'success',
        status === 'aceptada'
          ? 'Propuesta aceptada correctamente'
          : status === 'rechazada'
          ? 'Propuesta rechazada'
          : 'Operación actualizada correctamente',
        'Los cambios y notificaciones se guardaron en Firestore.'
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo actualizar la operación.');
      handleFirestoreError(err, OperationType.UPDATE, `operations/${operationId}`);
    }
  };

  const handleCreateClaim = async (
    targetType: ClaimTargetType,
    targetReference: string,
    subject: string,
    description: string
  ) => {
    if (!currentUser) return;
    const clmId = sanitizeId(`clm_${Date.now()}`);
    const claimCode = `REC-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`;
    const nowIso = new Date().toISOString();
    const newClaim: ClaimItem = {
      id: clmId,
      claimCode,
      reporterId: currentUser.uid,
      reporterName: currentUser.displayName,
      reporterEmail: currentUser.email,
      targetType,
      targetReference,
      subject,
      description,
      status: 'pendiente',
      messages: [],
      statusHistory: [
        {
          id: `csh_${Date.now()}`,
          timestamp: nowIso.slice(0, 16).replace('T', ' '),
          changedBy: currentUser.displayName,
          changedByRole: currentUser.role,
          fromStatus: 'pendiente',
          toStatus: 'pendiente',
          note: 'Reclamo generado por el cliente',
        },
      ],
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    try {
      await setDoc(doc(db, 'claims', clmId), newClaim);
      setClaims((prev) =>
        prev.some((c) => c.id === clmId) ? prev : [newClaim, ...prev]
      );
      // Notificar al Administrador
      const adminUser =
        users.find((u) => u.email.toLowerCase() === DEMO_ROLE_EMAILS.administrador) ||
        INITIAL_USERS.find((u) => u.role === 'administrador');
      if (adminUser) {
        await pushUserNotification(
          adminUser.uid,
          `Nuevo reclamo ${claimCode}: ${truncateText(subject, 50)}`,
          `${currentUser.displayName} ingresó un reclamo sobre "${truncateText(subject, 80)}": "${truncateText(description, 180)}"`,
          'warning',
          { targetSubView: 'admin_reclamos', targetClaimId: clmId, claimCode }
        );
      }
      notify(
        'success',
        `Reclamo ${claimCode} enviado correctamente`,
        'Administración revisará tu caso y responderá en el chat del reclamo a la brevedad.'
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo registrar el reclamo.');
      handleFirestoreError(err, OperationType.CREATE, `claims/${clmId}`);
    }
  };

  const handleUpdateClaimStatus = async (
    claimId: string,
    newStatus: ClaimStatus,
    note?: string,
    extraFields?: {
      solutionDescription?: string;
      dismissalReason?: string;
      reopenReason?: string;
    }
  ) => {
    const existing = claims.find((c) => c.id === claimId);
    if (!existing || !currentUser) return;
    const nowIso = new Date().toISOString();
    const claimCode = existing.claimCode || `#REC-${existing.id.replace('clm_', '').slice(-5).toUpperCase()}`;

    const historyEntry: ClaimStatusHistoryItem = {
      id: `csh_${Date.now()}`,
      timestamp: nowIso.slice(0, 16).replace('T', ' '),
      changedBy: currentUser.displayName,
      changedByRole: currentUser.role,
      fromStatus: existing.status,
      toStatus: newStatus,
      note:
        note ||
        extraFields?.solutionDescription ||
        extraFields?.dismissalReason ||
        extraFields?.reopenReason ||
        `Estado actualizado a ${newStatus}`,
    };

    const updated: ClaimItem = {
      ...existing,
      status: newStatus,
      updatedAtIso: nowIso,
      solutionDescription:
        extraFields?.solutionDescription !== undefined
          ? extraFields.solutionDescription
          : existing.solutionDescription,
      dismissalReason:
        extraFields?.dismissalReason !== undefined
          ? extraFields.dismissalReason
          : existing.dismissalReason,
      reopenReason:
        extraFields?.reopenReason !== undefined
          ? extraFields.reopenReason
          : existing.reopenReason,
      adminResolution:
        extraFields?.solutionDescription ||
        extraFields?.dismissalReason ||
        note ||
        existing.adminResolution ||
        '',
      resolvedAtIso: newStatus === 'solucionado' ? nowIso : existing.resolvedAtIso,
      statusHistory: [...(existing.statusHistory || []), historyEntry],
    };

    try {
      await setDoc(doc(db, 'claims', claimId), updated);
      setClaims((prev) => prev.map((c) => (c.id === claimId ? updated : c)));

      // Notificaciones automáticas obligatorias con número, confirmación y descripción/motivo
      if (newStatus === 'solucionado') {
        const solDesc = extraFields?.solutionDescription || note || 'Reclamo verificado y solucionado por Administración.';
        await pushUserNotification(
          existing.reporterId,
          `Reclamo #${claimCode} — ¡Solucionado!`,
          `Confirmación: Tu reclamo sobre "${existing.subject}" fue marcado como SOLUCIONADO por la Administración.\n\nDescripción de la solución:\n"${solDesc}"`,
          'success',
          { targetSubView: 'reclamos_usuario', targetClaimId: claimId, claimCode }
        );
      } else if (newStatus === 'en_revision') {
        await pushUserNotification(
          existing.reporterId,
          `Reclamo #${claimCode} — En Revisión`,
          `Tu reclamo sobre "${existing.subject}" fue puesto EN REVISIÓN por la Administración para coordinar su resolución.`,
          'info',
          { targetSubView: 'reclamos_usuario', targetClaimId: claimId, claimCode }
        );
      } else if (newStatus === 'pendiente') {
        await pushUserNotification(
          existing.reporterId,
          `Reclamo #${claimCode} — Reabierto`,
          `Tu reclamo sobre "${existing.subject}" fue reabierto por la Administración para seguimiento adicional.\n\nMotivo: "${extraFields?.reopenReason || note || 'En seguimiento'}"`,
          'info',
          { targetSubView: 'reclamos_usuario', targetClaimId: claimId, claimCode }
        );
      }

      notify(
        'success',
        `Reclamo ${claimCode} actualizado`,
        `El estado cambió a ${newStatus.toUpperCase().replace('_', ' ')} y se notificó al cliente.`
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo actualizar el estado del reclamo.');
      handleFirestoreError(err, OperationType.UPDATE, `claims/${claimId}`);
    }
  };

  const handleSendClaimMessage = async (claimId: string, text: string) => {
    const existing = claims.find((c) => c.id === claimId);
    if (!existing || !currentUser || !text.trim()) return;
    const nowIso = new Date().toISOString();
    const claimCode = existing.claimCode || `#REC-${existing.id.replace('clm_', '').slice(-5).toUpperCase()}`;

    const newMsg: ClaimMessage = {
      id: `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      senderId: currentUser.uid,
      senderName: currentUser.displayName,
      senderRole: currentUser.role,
      text: text.trim(),
      timestamp: nowIso.slice(0, 16).replace('T', ' '),
    };

    const updated: ClaimItem = {
      ...existing,
      messages: [...(existing.messages || []), newMsg],
      updatedAtIso: nowIso,
    };

    try {
      await setDoc(doc(db, 'claims', claimId), updated);
      setClaims((prev) => prev.map((c) => (c.id === claimId ? updated : c)));

      // Notificaciones automáticas bidireccionales
      if (currentUser.role === 'administrador') {
        await pushUserNotification(
          existing.reporterId,
          `Nueva respuesta en reclamo #${claimCode}`,
          `La Administración respondió en tu reclamo "${existing.subject}": "${truncateText(text, 150)}"`,
          'info',
          { targetSubView: 'reclamos_usuario', targetClaimId: claimId, claimCode }
        );
      } else {
        const adminUser =
          users.find((u) => u.email.toLowerCase() === DEMO_ROLE_EMAILS.administrador) ||
          INITIAL_USERS.find((u) => u.role === 'administrador');
        if (adminUser) {
          await pushUserNotification(
            adminUser.uid,
            `Mensaje de cliente en reclamo #${claimCode}`,
            `${currentUser.displayName} respondió en el reclamo "${existing.subject}": "${truncateText(text, 150)}"`,
            'info',
            { targetSubView: 'admin_reclamos', targetClaimId: claimId, claimCode }
          );
        }
      }
      notify('success', 'Mensaje enviado', 'Se guardó en la conversación del reclamo.');
    } catch (err) {
      notify('error', 'Error al enviar mensaje', 'No se pudo registrar el mensaje.');
      handleFirestoreError(err, OperationType.UPDATE, `claims/${claimId}`);
    }
  };

  const handleResolveClaim = async (
    claimId: string,
    status: ClaimStatus,
    adminResolution: string
  ) => {
    await handleUpdateClaimStatus(claimId, status, adminResolution, {
      solutionDescription: status === 'solucionado' ? adminResolution : undefined,
    });
  };

  const handleUpdateUserAdmin = async (uid: string, role: UserRole, active: boolean) => {
    const target = users.find((u) => u.uid === uid);
    if (!target) return;
    if (
      currentUser?.uid === uid ||
      currentUser?.email.toLowerCase() === target.email.toLowerCase() ||
      currentUser?.role === 'administrador' && target.role === 'administrador'
    ) {
      notify('error', 'Acción no permitida', 'No podés cambiar tu propio rol o estado desde esta sesión, ni modificar a otros administradores.');
      return;
    }
    const updated: UserProfile = {
      ...target,
      role,
      active,
      isAlsoOwner: role === 'propietario' ? true : target.isAlsoOwner,
    };
    try {
      await setDoc(doc(db, 'app_users', uid), updated, { merge: true });
      setUsers((prev) => {
        const next = prev.map((u) => (u.uid === uid ? updated : u));
        saveCachedUsers(next);
        return next;
      });
      await pushUserNotification(
        uid,
        'Actualización de rol / cuenta',
        `El administrador actualizó tu rol a ${role.toUpperCase()} (${active ? 'Activa' : 'Suspendida'}).`,
        'info'
      );
      notify(
        'success',
        'Rol cambiado exitosamente',
        `${updated.displayName}: Rol ${role.toUpperCase()} (${active ? 'Activa' : 'Inactiva'}).`
      );
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo actualizar el usuario.');
      handleFirestoreError(err, OperationType.UPDATE, `app_users/${uid}`);
    }
  };

  const handleAddCategory = async (name: string, kind: 'tipo_inmueble' | 'caracteristica') => {
    const catId = sanitizeId(`cat_${Date.now()}`);
    const newCat: CategoryConfigItem = { id: catId, name, kind, active: true };
    try {
      await setDoc(doc(db, 'categories', catId), newCat);
      setCategories((prev) =>
        prev.some((c) => c.id === catId) ? prev : [...prev, newCat]
      );
      notify('success', 'Categoría agregada correctamente', `Se incorporó "${name}" al catálogo.`);
    } catch (err) {
      notify('error', 'Error al guardar los datos', 'No se pudo crear la categoría.');
      handleFirestoreError(err, OperationType.CREATE, `categories/${catId}`);
    }
  };

  const handleToggleCategory = async (categoryId: string, active: boolean) => {
    const target = categories.find((c) => c.id === categoryId);
    if (!target) return;
    const updated = { ...target, active };
    try {
      await setDoc(doc(db, 'categories', categoryId), updated);
      setCategories((prev) => prev.map((c) => (c.id === categoryId ? updated : c)));
      notify('info', 'Catálogo actualizado', `"${target.name}" ahora está ${active ? 'activo' : 'inactivo'}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `categories/${categoryId}`);
    }
  };

  const handleDeleteCategory = async (categoryId: string) => {
    if (currentUser?.role !== 'administrador') return;
    const target = categories.find((category) => category.id === categoryId);
    if (!target) return;
    try {
      await deleteDoc(doc(db, 'categories', categoryId));
      setCategories((prev) => prev.filter((category) => category.id !== categoryId));
      notify('success', 'Categoría eliminada', `Se eliminó "${target.name}" del catálogo.`);
    } catch {
      notify('error', 'No se pudo eliminar', 'Intentá nuevamente.');
      throw new Error('No se pudo eliminar la categoría.');
    }
  };

  // ============================================================================
  // AI SMART SEARCH HANDLER (Server API + Flexible Engine for CABA/GBA & Price Ranges)
  // ============================================================================
  const handleRunAISearch = async (e?: React.FormEvent, customPrompt?: string) => {
    if (e) e.preventDefault();
    const promptToRun = (customPrompt ?? aiQuery).trim();
    if (!promptToRun) {
      notify('error', 'Error: faltan completar campos', 'Describí qué propiedad estás buscando para consultar a la IA.');
      return;
    }

    setAiLoading(true);
    setActiveSection('buscador_ia');
    // Mantenemos visible en el input lo que se buscó para que el usuario pueda ver su consulta y editarla
    setAiQuery(promptToRun);

    try {
      const flexibleLocalResult = buildFlexibleSmartSearch(
        promptToRun,
        approvedProperties
      ) as AISmartSearchResponse;

      // Respuesta instantánea (<1ms) para saludos, chistes, consultas fuera de tema o pedidos de aclaración
      if (flexibleLocalResult.isOffTopic || flexibleLocalResult.needsClarification) {
        setAiResult(flexibleLocalResult);
        setAiLoading(false);
        return;
      }

      let data: AISmartSearchResponse | null = null;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);

      try {
        const response = await fetch('/api/ai/smart-search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: promptToRun,
            properties: approvedProperties,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        const contentType = response.headers.get('content-type') || '';
        if (response.ok && contentType.includes('application/json')) {
          const serverData = (await response.json()) as AISmartSearchResponse;
          if (serverData && serverData.interpretedPreferences && Array.isArray(serverData.recommendations)) {
            const isOffTopic = Boolean(serverData.isOffTopic || flexibleLocalResult.isOffTopic);
            const needsClarification = Boolean(
              serverData.needsClarification || flexibleLocalResult.needsClarification
            );

            if (isOffTopic || needsClarification) {
              data = {
                ...serverData,
                recommendations: [],
                isOffTopic,
                needsClarification,
                assistantMessage:
                  serverData.assistantMessage || flexibleLocalResult.assistantMessage,
              };
            } else {
              const mergedMap = new Map<string, AISmartSearchResponse['recommendations'][number]>();
              for (const r of serverData.recommendations) {
                if (r && r.propertyId && (r.matchScore || 0) >= 55) {
                  mergedMap.set(r.propertyId, r);
                }
              }
              for (const localRec of flexibleLocalResult.recommendations) {
                if (localRec && (localRec.matchScore || 0) >= 55) {
                  const existing = mergedMap.get(localRec.propertyId);
                  if (!existing || localRec.matchScore > existing.matchScore) {
                    mergedMap.set(localRec.propertyId, localRec);
                  }
                }
              }
              const mergedRecs = Array.from(mergedMap.values()).sort(
                (a, b) => b.matchScore - a.matchScore
              );

              const assistantMessage =
                serverData.assistantMessage ||
                flexibleLocalResult.assistantMessage ||
                (mergedRecs.length > 0
                  ? `Encontré ${mergedRecs.length} ${
                      mergedRecs.length === 1 ? 'inmueble disponible' : 'inmuebles disponibles'
                    } en el catálogo que coinciden con tu búsqueda.`
                  : 'No hay inmuebles que coincidan con esos criterios. Probá ampliar la zona o el rango de precio.');

              data = {
                assistantMessage,
                isOffTopic: false,
                needsClarification: false,
                interpretedPreferences: {
                  ...serverData.interpretedPreferences,
                  summary:
                    flexibleLocalResult.interpretedPreferences.maxPrice > 0
                      ? flexibleLocalResult.interpretedPreferences.summary
                      : serverData.interpretedPreferences.summary ||
                        flexibleLocalResult.interpretedPreferences.summary,
                  maxPrice:
                    flexibleLocalResult.interpretedPreferences.maxPrice > 0
                      ? flexibleLocalResult.interpretedPreferences.maxPrice
                      : serverData.interpretedPreferences.maxPrice || 0,
                  preferredLocations:
                    flexibleLocalResult.interpretedPreferences.preferredLocations.length > 0 &&
                    !flexibleLocalResult.interpretedPreferences.preferredLocations[0]
                      .toLowerCase()
                      .includes('todas las zonas')
                      ? flexibleLocalResult.interpretedPreferences.preferredLocations
                      : serverData.interpretedPreferences.preferredLocations,
                },
                recommendations: mergedRecs,
              };
            }
          }
        }
      } catch {
        // Si el endpoint tarda o está en hosting estático, usamos inmediatamente el motor flexible local
        clearTimeout(timeoutId);
      }

      if (!data) {
        data = flexibleLocalResult;
      }

      setAiResult(data);
      if (data.recommendations.length > 0) {
        notify(
          'success',
          `IA encontró ${data.recommendations.length} ${
            data.recommendations.length === 1 ? 'propiedad compatible' : 'propiedades compatibles'
          }`,
          'Resultados obtenidos analizando las propiedades reales en Firestore.'
        );
      } else {
        notify(
          'info',
          'Sin coincidencias exactas',
          'No se encontraron propiedades que cumplan todos esos criterios. Probá ajustando tu búsqueda.'
        );
      }
    } finally {
      setAiLoading(false);
    }
  };

  const resetFilters = () => {
    setSearchQuery('');
    setFilterOperation('todos');
    setFilterPropertyType('todos');
    setFilterMaxPrice('');
    setFilterMinRooms(0);
    setFilterMinSurface('');
    setFilterFeatures([]);
    setSortBy('fecha_desc');
  };

  // Role-specific menu items strictly for the logged-in user (inside Hamburger Drawer)
  const roleNavButtons = useMemo(() => {
    if (!currentUser) return [];
    const items: { id: WorkspaceSubView; label: string }[] = [];

    if (currentUser.role === 'cliente') {
      items.push(
        { id: 'cliente_favoritos', label: `Mis Favoritos (${favoriteIds.length})` },
        { id: 'cliente_visitas', label: 'Mis Visitas Programadas' },
        { id: 'cliente_operaciones', label: 'Mis Solicitudes y Reservas' },
        { id: 'cliente_consultas', label: 'Mis Consultas / Chat' }
      );
      const isOwnerCapable =
        currentUser.isAlsoOwner ||
        properties.some((p) => isUserOwnerOfProperty(p, currentUser, users));
      if (isOwnerCapable) {
        items.push(
          { id: 'propietario_inmuebles', label: 'Mis propiedades (Propietario)' },
          { id: 'propietario_visitas', label: 'Visitas a mis propiedades' },
          { id: 'propietario_operaciones', label: 'Ofertas Recibidas' },
          { id: 'propietario_consultas', label: 'Chat con Interesados' }
        );
      }
      items.push({ id: 'reclamos_usuario', label: 'Soporte y Reclamos' });
    } else if (currentUser.role === 'propietario') {
      items.push(
        { id: 'propietario_inmuebles', label: 'Mis propiedades' },
        { id: 'propietario_visitas', label: 'Visitas Recibidas' },
        { id: 'propietario_operaciones', label: 'Ofertas y Contratos' },
        { id: 'propietario_consultas', label: 'Chat con Interesados' },
        { id: 'cliente_favoritos', label: `Mis Favoritos (${favoriteIds.length})` },
        { id: 'cliente_visitas', label: 'Mis Visitas como Cliente' },
        { id: 'cliente_operaciones', label: 'Mis Solicitudes como Cliente' },
        { id: 'cliente_consultas', label: 'Mis Consultas como Cliente' },
        { id: 'reclamos_usuario', label: 'Soporte y Reclamos' }
      );
    } else if (currentUser.role === 'agente') {
      items.push(
        { id: 'agente_cartera', label: 'Propiedades Asignadas a Mi Cargo' },
        { id: 'agente_visitas', label: 'Agenda de Visitas' },
        { id: 'agente_operaciones', label: 'Operaciones y Contratos' },
        { id: 'agente_consultas', label: 'Atención de Consultas / Chat' },
        { id: 'reclamos_usuario', label: 'Soporte y Reclamos' }
      );
    } else if (currentUser.role === 'administrador') {
      items.push(
        { id: 'admin_dashboard', label: 'Panel de Control y Métricas' },
        { id: 'admin_publicaciones', label: 'Moderación y Asignación de Agentes' },
        { id: 'admin_usuarios', label: 'Gestión de Usuarios y Roles' },
        { id: 'admin_categorias', label: 'Tipos y Características' },
        { id: 'admin_reclamos', label: 'Centro de Reclamos' }
      );
    }
    return items;
  }, [currentUser, favoriteIds.length, properties, users]);

  const heroFeaturedProperty =
    approvedProperties.find((p) => p.id === 'prop_casa_quilmes_pileta') ||
    approvedProperties[0] ||
    INITIAL_PROPERTIES[0];

  const markAllNotificationsRead = async () => {
    const unread = myNotifications.filter((n) => !n.read);
    setNotifications((prev) =>
      prev.map((n) => (n.userId === currentUser?.uid ? { ...n, read: true } : n))
    );
    for (const item of unread) {
      try {
        await updateDoc(doc(db, 'notifications', item.id), { read: true });
      } catch {
        // ignore
      }
    }
  };

  /**
   * Al apretar cualquier cartel de notificación, lleva directamente a la sección
   * correspondiente según el contenido de la notificación y el rol del usuario.
   */
  const handleNotificationClick = (n: NotificationItem) => {
    if (!currentUser) return;
    setShowNotifDropdown(false);
    setSelectedProperty(null);

    if (!n.read) {
      setNotifications((prev) =>
        prev.map((item) => (item.id === n.id ? { ...item, read: true } : item))
      );
      updateDoc(doc(db, 'notifications', n.id), { read: true }).catch(() => {});
    }

    const text = `${n.title} ${n.message}`.toLowerCase();
    const isOwnerCapable =
      currentUser.role === 'propietario' ||
      (currentUser.role === 'cliente' && Boolean(currentUser.isAlsoOwner));

    let destinationSubView: WorkspaceSubView = getDefaultSubViewForRole(currentUser.role);

    if (n.targetClaimId) {
      setSelectedClaimId(n.targetClaimId);
      destinationSubView =
        currentUser.role === 'administrador' ? 'admin_reclamos' : 'reclamos_usuario';
    } else if (n.targetSubView) {
      destinationSubView = n.targetSubView as WorkspaceSubView;
    } else if (text.includes('reclamo')) {
      destinationSubView =
        currentUser.role === 'administrador' ? 'admin_reclamos' : 'reclamos_usuario';
    } else if (text.includes('visita') || text.includes('agenda')) {
      if (currentUser.role === 'agente') {
        destinationSubView = 'agente_visitas';
      } else if (
        text.includes('nueva solicitud de visita') &&
        isOwnerCapable
      ) {
        destinationSubView = 'propietario_visitas';
      } else if (currentUser.role === 'propietario' && !text.includes('tu reserva')) {
        destinationSubView = 'propietario_visitas';
      } else {
        destinationSubView = 'cliente_visitas';
      }
    } else if (
      text.includes('consulta') ||
      text.includes('mensaje') ||
      text.includes('respuesta') ||
      text.includes('conversación') ||
      text.includes('chat')
    ) {
      if (currentUser.role === 'agente') {
        destinationSubView = 'agente_consultas';
      } else if (
        (text.includes('nueva consulta') || text.includes('nuevo mensaje de')) &&
        isOwnerCapable
      ) {
        destinationSubView = 'propietario_consultas';
      } else if (currentUser.role === 'propietario' && !text.includes('tu conversación')) {
        destinationSubView = 'propietario_consultas';
      } else {
        destinationSubView = 'cliente_consultas';
      }
    } else if (
      text.includes('oferta') ||
      text.includes('operación') ||
      text.includes('contrato') ||
      text.includes('propuesta') ||
      text.includes('solicitud aprobada') ||
      text.includes('solicitud rechazada') ||
      text.includes('solicitud en_revision')
    ) {
      if (currentUser.role === 'agente') {
        destinationSubView = 'agente_operaciones';
      } else if (text.includes('nueva oferta') && isOwnerCapable) {
        destinationSubView = 'propietario_operaciones';
      } else if (currentUser.role === 'propietario' && text.includes('oferta')) {
        destinationSubView = 'propietario_operaciones';
      } else {
        destinationSubView = 'cliente_operaciones';
      }
    } else if (
      text.includes('publicación') ||
      text.includes('propiedad') ||
      text.includes('agente') ||
      text.includes('asignación') ||
      text.includes('revisión') ||
      text.includes('moderación') ||
      text.includes('cartera')
    ) {
      if (currentUser.role === 'administrador') {
        destinationSubView = 'admin_publicaciones';
      } else if (currentUser.role === 'agente') {
        destinationSubView = 'agente_cartera';
      } else if (isOwnerCapable) {
        destinationSubView = 'propietario_inmuebles';
      } else {
        destinationSubView = 'cliente_favoritos';
      }
    } else if (text.includes('rol') || text.includes('usuario')) {
      destinationSubView =
        currentUser.role === 'administrador'
          ? 'admin_usuarios'
          : getDefaultSubViewForRole(currentUser.role);
    }

    setActiveSection('panel_rol');
    setActiveSubView(destinationSubView);
  };

  // Reclamos según rol
  const scopedClaims = useMemo(() => {
    if (!currentUser) return [];
    if (currentUser.role === 'administrador') return claims;
    return claims.filter((c) => c.reporterId === currentUser.uid);
  }, [claims, currentUser]);

  const notificationPanelCardClass =
    'bg-white text-[#303638] border-2 border-[#173B43]/30 ring-1 ring-[#173B43]/15 rounded-2xl shadow-[0_24px_60px_-12px_rgba(23,59,67,0.38),0_10px_24px_-6px_rgba(0,0,0,0.22)] p-3.5 sm:p-4 space-y-3';

  const renderNotificationsPanelContent = () => (
    <>
      <div className="flex items-center justify-between border-b border-[#D5BFA0] pb-2.5">
        <div>
          <span className="text-xs uppercase tracking-wider font-bold text-[#173B43] block">
            Mis Notificaciones ({myNotifications.length})
          </span>
          <span className="text-[10px] text-[#303638]/70">
            Tocá cualquier cartel para ir directamente a esa sección
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowNotifDropdown(false)}
          aria-label="Cerrar notificaciones"
          title="Cerrar notificaciones"
          className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-600 hover:text-white border border-red-300 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4 stroke-[2.5]" />
        </button>
      </div>
      {myNotifications.length === 0 ? (
        <p className="text-xs text-[#303638]/70 py-4 text-center">
          No tenés notificaciones recientes.
        </p>
      ) : (
        <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
          {myNotifications.slice(0, 12).map((n) => {
            const lowerTitle = n.title.toLowerCase();
            const isRejectedOrError =
              n.type === 'warning' ||
              lowerTitle.includes('rechaza') ||
              lowerTitle.includes('cancel');
            const isPendingOrReview =
              lowerTitle.includes('pendiente') ||
              lowerTitle.includes('revisión') ||
              lowerTitle.includes('solicitud');
            const isSuccess =
              n.type === 'success' ||
              lowerTitle.includes('aprobada') ||
              lowerTitle.includes('confirmada') ||
              lowerTitle.includes('asignado');

            const cardColorClass = isRejectedOrError
              ? 'bg-red-50 border-red-300 hover:border-red-500'
              : isSuccess
              ? 'bg-[#F8F6F1] border-[#D5BFA0] hover:border-[#173B43]'
              : isPendingOrReview
              ? 'bg-amber-50 border-amber-300 hover:border-amber-500'
              : 'bg-[#F8F6F1] border-[#D5BFA0] hover:border-[#173B43]';

            const titleColorClass = isRejectedOrError
              ? 'text-red-800'
              : isSuccess
              ? 'text-[#173B43]'
              : isPendingOrReview
              ? 'text-amber-900'
              : 'text-[#173B43]';

            return (
              <button
                key={n.id}
                type="button"
                onClick={() => handleNotificationClick(n)}
                className={`w-full text-left p-3 rounded-xl border text-xs space-y-1.5 transition-all cursor-pointer group ${cardColorClass}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {isRejectedOrError && (
                      <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                    )}
                    {isSuccess && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    )}
                    {isPendingOrReview && !isSuccess && (
                      <Clock className="w-4 h-4 text-amber-700 shrink-0" />
                    )}
                    {!isRejectedOrError && !isSuccess && !isPendingOrReview && (
                      <Info className="w-4 h-4 text-[#173B43] shrink-0" />
                    )}
                    <span className={`font-bold leading-snug ${titleColorClass}`}>
                      {n.title}
                    </span>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0 text-[#303638]/60 group-hover:text-[#303638] group-hover:translate-x-0.5 transition-all mt-0.5" />
                </div>
                <p className="text-[#303638]/85 leading-snug">{n.message}</p>
                <div className="flex items-center justify-between pt-0.5 text-[10px]">
                  <span className="text-[#303638]/65 font-tabular">
                    {n.createdAtIso.slice(0, 16).replace('T', ' ')}
                  </span>
                  <span className="font-semibold text-[#173B43] group-hover:underline">
                    {n.targetClaimId
                      ? `Ver Reclamo ${n.claimCode ? '#' + n.claimCode : ''} →`
                      : 'Ir a la sección →'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </>
  );

  return (
    <div className={activeSection === 'buscador_ia' ? "fixed inset-0 h-[100dvh] flex flex-col bg-[#FCFBF7] text-[#1F241F] overflow-hidden" : "min-h-screen flex flex-col bg-[#FCFBF7] text-[#1F241F]"}>
      {/* =====================================================================
          TOAST NOTIFICATIONS (Arriba y compacto en celular; abajo a la derecha en tablet/PC)
         ===================================================================== */}
      <div className="fixed top-2.5 left-2.5 right-2.5 sm:top-auto sm:left-auto sm:bottom-6 sm:right-6 z-[99999] flex flex-col gap-1.5 sm:gap-2.5 max-w-sm mx-auto sm:max-w-md sm:w-full sm:mx-0 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-start gap-2 sm:gap-3 p-2.5 sm:p-4 rounded-xl sm:rounded-sm border sm:border-2 shadow-xl sm:shadow-2xl backdrop-blur-md animate-fade-slide ${
              t.type === 'success'
                ? 'bg-emerald-50 text-emerald-950 border-emerald-600 shadow-lg ring-1 sm:ring-2 ring-emerald-600/20'
                : t.type === 'error'
                ? 'bg-[#FDF2F2] text-[#691C1C] border-red-500 shadow-red-950/15 ring-1 sm:ring-2 ring-red-500/20'
                : 'bg-[#FEF9EE] text-[#5C3B00] border-amber-500 shadow-amber-950/15 ring-1 sm:ring-2 ring-amber-500/20'
            }`}
          >
            <div className="shrink-0 mt-0.5">
              {t.type === 'success' && (
                <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full bg-emerald-700 text-white flex items-center justify-center shadow-sm ring-1 sm:ring-2 ring-emerald-600/30">
                  <CheckCircle2 className="w-3.5 h-3.5 sm:w-5 sm:h-5 stroke-[2.5] text-white" />
                </div>
              )}
              {t.type === 'error' && (
                <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full bg-red-600 text-white flex items-center justify-center shadow-xs">
                  <XCircle className="w-3.5 h-3.5 sm:w-4 sm:h-4 stroke-[2.5]" />
                </div>
              )}
              {t.type === 'info' && (
                <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full bg-amber-500 text-white flex items-center justify-center shadow-xs">
                  <Info className="w-3.5 h-3.5 sm:w-4 sm:h-4 stroke-[2.5]" />
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0 text-[11px] sm:text-xs">
              <div className="font-bold text-xs sm:text-sm leading-tight sm:leading-snug break-words">
                {t.title}
              </div>
              {t.description && (
                <p className="opacity-90 mt-0.5 sm:mt-1 leading-snug sm:leading-relaxed text-[10.5px] sm:text-[12px] break-words">
                  {t.description}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
              title="Cerrar aviso"
              className="p-0.5 sm:p-1 rounded-sm text-current/60 hover:text-current hover:bg-black/5 transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5 sm:w-4 sm:h-4 stroke-[2.5]" />
            </button>
          </div>
        ))}
      </div>

      {/* =====================================================================
          MINIMALIST ARCHITECTURAL HEADER WITH INTEGRATED HAMBURGER MENU
         ===================================================================== */}
      <header
        className={`site-header sticky top-0 z-40 bg-[#F8F6F1]/95 backdrop-blur-md border-b border-[#D5BFA0] ${
          activeSection === 'buscador_ia' ? 'hidden sm:block' : ''
        }`}
      >
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-14 sm:h-20 flex items-center justify-between gap-2 sm:gap-4">
          {/* Left: Hamburger Menu Button + Brand Wordmark */}
          <div className="flex items-center gap-2 sm:gap-4 min-w-0">
            <button
              type="button"
              onClick={() => setIsSideMenuOpen((prev) => !prev)}
              className="p-2 sm:p-2.5 min-h-[40px] min-w-[40px] text-[#303638] hover:bg-white/60 border border-[#D5BFA0] rounded-xl transition-colors flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs shrink-0"
              aria-label="Abrir menú de navegación"
            >
              <Menu className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('catalogo')}
              className="text-left cursor-pointer group min-w-0"
            >
              <span className="text-base sm:text-xl font-serif-display font-normal tracking-tight text-[#303638] block leading-none truncate">
                ClaveHogar
              </span>
              <span className="text-[8px] sm:text-[9px] uppercase tracking-[0.12em] sm:tracking-[0.2em] font-medium text-[#303638]/70 block mt-0.5 truncate">
                Alquileres &amp; Ventas
              </span>
            </button>
          </div>

          {/* Center: Clean Editorial Navigation Links (Desktop >=1024px) */}
          <nav className="hidden lg:flex items-center gap-2 bg-white/60 p-1.5 rounded-full border border-[#D5BFA0] shadow-2xs">
            <button
              type="button"
              onClick={() => setActiveSection('catalogo')}
              className={`text-xs font-semibold px-4 py-2 rounded-full transition-all cursor-pointer whitespace-nowrap ${
                activeSection === 'catalogo'
                  ? 'bg-[#173B43] text-[#F8F6F1] shadow-xs'
                  : 'text-[#303638]/75 hover:text-[#303638] hover:bg-white/80'
              }`}
            >
              Catálogo
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('buscador_ia')}
              className={`text-xs font-semibold px-4 py-2 rounded-full transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                activeSection === 'buscador_ia'
                  ? 'bg-[#173B43] text-[#F8F6F1] shadow-xs'
                  : 'text-[#303638]/75 hover:text-[#303638] hover:bg-white/80'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-[#D5BFA0]" />
              Asistente IA
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('comparador')}
              className={`text-xs font-semibold px-4 py-2 rounded-full transition-all cursor-pointer whitespace-nowrap ${
                activeSection === 'comparador'
                  ? 'bg-[#173B43] text-[#F8F6F1] shadow-xs'
                  : 'text-[#303638]/75 hover:text-[#303638] hover:bg-white/80'
              }`}
            >
              Comparador ({comparedIds.length})
            </button>
            {currentUser && (
              <button
                type="button"
                onClick={() => setActiveSection('panel_rol')}
                className={`text-xs font-semibold px-4 py-2 rounded-full transition-all cursor-pointer whitespace-nowrap ${
                  activeSection === 'panel_rol'
                    ? 'bg-[#173B43] text-[#F8F6F1] shadow-xs'
                    : 'text-[#303638]/75 hover:text-[#303638] hover:bg-white/80'
                }`}
              >
                Mi Espacio
              </button>
            )}
          </nav>

          {/* Right: Auth, Install & User Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <div className="hidden lg:flex items-center">
              <PWAInstallButton variant="header" />
            </div>
            {!currentUser ? (
              <>
                <button
                  type="button"
                  onClick={() => openAuthModal('login')}
                  className="px-2.5 sm:px-4 py-2 text-[11px] sm:text-xs uppercase tracking-wider font-semibold text-[#303638] border border-[#D5BFA0] hover:bg-white rounded-xl transition-colors cursor-pointer whitespace-nowrap"
                >
                  Ingresar
                </button>
                <button
                  type="button"
                  onClick={() => openAuthModal('register')}
                  className="hidden sm:inline-flex px-4 py-2 text-xs uppercase tracking-wider font-semibold text-white bg-[#173B43] hover:bg-[#122e35] rounded-xl transition-colors cursor-pointer shadow-xs whitespace-nowrap"
                >
                  Registrarse
                </button>
              </>
            ) : (
              <div className="flex items-center gap-1.5 sm:gap-2.5">
                {/* Notifications Bell */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setShowNotifDropdown((prev) => !prev);
                      if (!showNotifDropdown && unreadCount > 0) {
                        markAllNotificationsRead();
                      }
                    }}
                    className="relative p-2 sm:p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center text-[#303638] hover:bg-white border border-[#D5BFA0] rounded-xl transition-colors cursor-pointer shadow-2xs"
                    title="Notificaciones"
                  >
                    <Bell className="w-4 h-4" />
                    {unreadCount > 0 && (
                      <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-red-600 text-[10px] font-bold flex items-center justify-center text-white">
                        {unreadCount}
                      </span>
                    )}
                  </button>

                  {showNotifDropdown && (
                    <div
                      className={`hidden sm:block sm:absolute sm:right-0 sm:top-auto sm:mt-2 sm:w-96 z-50 ${notificationPanelCardClass}`}
                    >
                      {renderNotificationsPanelContent()}
                    </div>
                  )}
                </div>

                {/* User Profile Button matching Image 1 & 2 */}
                <button
                  type="button"
                  onClick={() => openAuthModal('profile')}
                  className="flex items-center gap-0 sm:gap-2.5 p-0 sm:px-3 sm:py-1.5 bg-transparent sm:bg-white/70 sm:hover:bg-white border-0 sm:border sm:border-[#D5BFA0] rounded-full text-left transition-colors cursor-pointer sm:shadow-2xs"
                >
                  <div className="w-9 h-9 sm:w-7 sm:h-7 rounded-full overflow-hidden bg-[#173B43] text-white flex items-center justify-center shrink-0">
                    {currentUser.photoUrl ? (
                      <img
                        src={currentUser.photoUrl}
                        alt={currentUser.displayName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <User className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-white" />
                    )}
                  </div>
                  <div className="hidden sm:block">
                    <div className="text-xs font-semibold text-[#303638] leading-none">
                      {currentUser.displayName.split(' ')[0]}
                    </div>
                    <div className="text-[9px] text-[#303638]/60 uppercase tracking-wider leading-none mt-0.5 font-medium">
                      {currentUser.role === 'cliente' && currentUser.isAlsoOwner
                        ? 'CLIENTE / PROP.'
                        : currentUser.role.toUpperCase()}
                    </div>
                  </div>
                </button>

                {/* Logout Button */}
                <button
                  type="button"
                  onClick={requestLogout}
                  className="p-2 sm:p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center text-[#303638] hover:text-[#C87955] hover:bg-white border border-[#D5BFA0] rounded-xl transition-colors cursor-pointer shadow-2xs"
                  title="Cerrar sesión"
                  aria-label="Cerrar sesión"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Mobile-only dark overlay behind notifications panel */}
      {currentUser && showNotifDropdown && (
        <>
          <div
            onClick={() => setShowNotifDropdown(false)}
            className="sm:hidden fixed inset-0 z-[45] bg-[#1F241F]/55 transition-opacity"
            aria-hidden="true"
          />
          <div
            className={`sm:hidden fixed left-3 right-3 top-[70px] z-50 ${notificationPanelCardClass}`}
          >
            {renderNotificationsPanelContent()}
          </div>
        </>
      )}

      <OfflineIndicator />

      {/* =====================================================================
          SLIDE-OVER HAMBURGER LATERAL MENU PANEL
         ===================================================================== */}
      {isSideMenuOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            onClick={() => setIsSideMenuOpen(false)}
            className="fixed inset-0 bg-[#1F241F]/50 transition-opacity"
            aria-hidden="true"
          />

          <aside className="relative z-10 w-80 max-w-[85vw] bg-[#FCFBF7] border-r border-[#D5BFA0] h-full flex flex-col justify-between overflow-y-auto p-6">
            <div className="space-y-5">
              <div className="flex items-center justify-between border-b border-[#D5BFA0] pb-4">
                <div>
                  <span className="text-xl font-serif-display font-semibold text-[#173B43] block leading-tight">
                    ClaveHogar
                  </span>
                  <span className="text-[10px] uppercase tracking-[0.2em] text-[#B86F52] block">
                    Navegación General
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSideMenuOpen(false)}
                  className="p-2 text-[#173B43] hover:bg-[#F8F6F1] rounded-sm"
                  aria-label="Cerrar menú"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="text-[10px] uppercase tracking-[0.2em] text-[#173B43]/60 font-semibold px-2 mb-2">
                  Explorar Plataforma
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSection('catalogo');
                    setIsSideMenuOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-2.5 text-sm font-medium rounded-sm transition-colors ${
                    activeSection === 'catalogo'
                      ? 'bg-[#173B43] text-[#FCFBF7]'
                      : 'text-[#1F241F] hover:bg-[#F8F6F1]'
                  }`}
                >
                  Catálogo de Propiedades
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSection('buscador_ia');
                    setIsSideMenuOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-2.5 text-sm font-medium rounded-sm transition-colors ${
                    activeSection === 'buscador_ia'
                      ? 'bg-[#173B43] text-[#FCFBF7]'
                      : 'text-[#1F241F] hover:bg-[#F8F6F1]'
                  }`}
                >
                  Buscador Inteligente con IA
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSection('comparador');
                    setIsSideMenuOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-2.5 text-sm font-medium rounded-sm transition-colors ${
                    activeSection === 'comparador'
                      ? 'bg-[#173B43] text-[#FCFBF7]'
                      : 'text-[#1F241F] hover:bg-[#F8F6F1]'
                  }`}
                >
                  Comparador de Inmuebles ({comparedIds.length})
                </button>
                <div className="pt-2">
                  <PWAInstallButton
                    variant="drawer"
                    onInstalled={() => setIsSideMenuOpen(false)}
                  />
                </div>
              </div>

              {currentUser ? (
                <div className="space-y-2 pt-2 border-t border-[#D5BFA0]">
                  <div className="px-2 py-1 flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-full overflow-hidden bg-[#173B43] text-[#FCFBF7] flex items-center justify-center shrink-0">
                      {currentUser.photoUrl ? (
                        <img
                          src={currentUser.photoUrl}
                          alt={currentUser.displayName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <User className="w-4 h-4 text-[#FCFBF7]" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <span className="text-[10px] uppercase tracking-[0.2em] text-[#B86F52] font-semibold block">
                        {currentUser.role === 'cliente' && currentUser.isAlsoOwner
                          ? 'Cliente y Propietario'
                          : `Opciones de ${currentUser.role}`}
                      </span>
                      <span className="text-sm font-serif-display font-semibold text-[#173B43] truncate block">
                        {currentUser.displayName}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    {roleNavButtons.map((btn) => (
                      <button
                        key={btn.id}
                        type="button"
                        onClick={() => {
                          setActiveSection('panel_rol');
                          setActiveSubView(btn.id);
                          setIsSideMenuOpen(false);
                        }}
                        className={`w-full text-left px-3.5 py-2.5 text-xs font-semibold rounded-sm transition-colors ${
                          activeSection === 'panel_rol' && activeSubView === btn.id
                            ? 'bg-[#173B43] text-[#FCFBF7]'
                            : 'text-[#173B43] hover:bg-[#F8F6F1]'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3 pt-4 border-t border-[#D5BFA0]">
                  <p className="text-xs text-[#173B43]/80 px-1">
                    Iniciá sesión para acceder a tus favoritos, reservas, publicaciones y chat.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setIsSideMenuOpen(false);
                      openAuthModal('login');
                    }}
                    className="w-full py-2.5 px-4 text-xs uppercase tracking-widest font-semibold text-[#FCFBF7] bg-[#173B43] rounded-sm"
                  >
                    Iniciar sesión
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsSideMenuOpen(false);
                      openAuthModal('register');
                    }}
                    className="w-full py-2.5 px-4 text-xs uppercase tracking-widest font-semibold text-[#173B43] border border-[#D5BFA0] bg-[#F8F6F1] rounded-sm"
                  >
                    Registrarse
                  </button>
                </div>
              )}
            </div>

            {currentUser && (
              <div className="pt-4 border-t border-[#D5BFA0] space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsSideMenuOpen(false);
                    openAuthModal('profile');
                  }}
                  className="w-full text-left px-3.5 py-2 text-xs font-semibold text-[#173B43] hover:bg-[#F8F6F1] rounded-sm"
                >
                  Mi Perfil Personal y Foto
                </button>
                <button
                  type="button"
                  onClick={requestLogout}
                  className="w-full text-left px-3.5 py-2.5 min-h-[44px] text-xs font-semibold text-[#B86F52] hover:bg-[#F8F6F1] rounded-sm cursor-pointer"
                >
                  Cerrar sesión
                </button>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* =====================================================================
          MAIN VIEWPORT CONTENT
         ===================================================================== */}
      <main
        className={
          activeSection === 'buscador_ia'
            ? 'flex-1 min-h-0 flex flex-col overflow-hidden sm:pb-14 lg:pb-0'
            : 'flex-1 pb-16 lg:pb-0'
        }
      >
        {/* ===================================================================
            VIEW 1: CATÁLOGO PRINCIPAL + HERO EDITORIAL ARQUITECTÓNICO
           =================================================================== */}
        {activeSection === 'catalogo' && (
          <div>
            {/* Full-width Banner Image Hero with AI Search & Slogan Overlay */}
            <section className="catalog-hero relative w-full min-h-[440px] sm:min-h-[520px] lg:min-h-[600px] flex items-center justify-center overflow-hidden bg-[#173B43]">
              <div className="absolute inset-0 z-0">
                <img
                  src={HERO_IMAGE}
                  alt="ClaveHogar Residencia Exclusiva"
                  className="w-full h-full object-cover object-center scale-105 brightness-[0.85] contrast-[1.05]"
                  referrerPolicy="no-referrer"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/30" />
              </div>

              <div className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-16 text-center space-y-6 sm:space-y-8 w-full">
                <div className="space-y-3 animate-fade-slide">
                  <div className="hero-tagline">
                    <span>La clave para encontrar tu lugar.</span>
                  </div>

                  <h1 className="text-3xl sm:text-5xl lg:text-6xl font-serif-display font-bold text-white tracking-tight leading-[1.1] max-w-3xl mx-auto drop-shadow-md">
                    Arquitectura pensada <span className="hero-title-accent">para ser habitada.</span>
                  </h1>

                  <p className="text-sm sm:text-base text-[#F4EFE6]/90 max-w-2xl mx-auto leading-relaxed font-medium">
                    Explorá residencias, casas con jardín y departamentos seleccionados con luz cálida y diseño sofisticado.
                  </p>
                </div>

                {/* Floating AI Search Box on top of the banner image */}
                <form
                  onSubmit={(e) => handleRunAISearch(e)}
                  className="card-floating bg-white/95 backdrop-blur-md p-4 sm:p-6 rounded-2xl border-2 border-[#D5BFA0] shadow-2xl max-w-3xl mx-auto text-left space-y-3.5 animate-fade-slide"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D5BFA0]/60 pb-2.5">
                    <div className="flex items-center gap-2 text-[11px] sm:text-xs uppercase tracking-wider font-bold text-[#173B43]">
                      <Sparkles className="w-4 h-4 text-[#C87955] shrink-0" />
                      <span>Buscador Inteligente con Asistente IA</span>
                    </div>
                    <span className="text-[11px] text-[#303638]/60 font-semibold font-tabular">Clave v2.4</span>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-3">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-[#303638]/50 absolute left-3.5 top-3.5" />
                      <input
                        type="text"
                        value={aiQuery}
                        onChange={(e) => setAiQuery(e.target.value)}
                        placeholder="Describí tu espacio ideal (ej: Casa con pileta en Quilmes o dúplex en Palermo)..."
                        className="w-full pl-10 pr-4 py-3 text-xs sm:text-sm bg-white text-[#303638] placeholder:text-[#303638]/50 rounded-xl border border-[#D5BFA0] focus:outline-none focus:border-[#173B43] font-medium shadow-2xs"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={aiLoading}
                      className="px-6 py-3 text-xs uppercase tracking-wider font-bold text-white bg-[#173B43] hover:bg-[#122e35] rounded-xl transition-all shrink-0 cursor-pointer shadow-xs flex items-center justify-center gap-2"
                    >
                      <span>{aiLoading ? 'Analizando...' : 'Buscar con IA'}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                    <span className="font-semibold text-[#303638]/70">Sugerencias:</span>
                    <button
                      type="button"
                      onClick={() => {
                        setAiQuery(AI_PROMPT_SUGGESTIONS[0]);
                        handleRunAISearch(undefined, AI_PROMPT_SUGGESTIONS[0]);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-[#F8F6F1] text-[#303638] border border-[#D5BFA0] hover:border-[#173B43] transition-colors cursor-pointer font-medium"
                    >
                      Casa 3 hab. con pileta en Quilmes
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAiQuery(AI_PROMPT_SUGGESTIONS[1]);
                        handleRunAISearch(undefined, AI_PROMPT_SUGGESTIONS[1]);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-[#F8F6F1] text-[#303638] border border-[#D5BFA0] hover:border-[#173B43] transition-colors cursor-pointer font-medium"
                    >
                      Dúplex en Palermo con terraza
                    </button>
                  </div>
                </form>
              </div>
            </section>

            {/* Floating Filter & Search Bar matching Image 1 */}
            <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-8 sm:pt-10">
              <div className="card-floating bg-white border border-[#D5BFA0] rounded-2xl p-3.5 sm:p-5 space-y-4 shadow-sm">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-center">
                  <div className="lg:col-span-4 relative">
                    <Search className="w-4 h-4 text-[#303638]/50 absolute left-3.5 top-3.5" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Buscar por localidad (Ej: Nord, Palermo...) o dirección o título"
                      className="w-full pl-10 pr-4 py-2.5 text-xs bg-[#F8F6F1]/60 border border-[#D5BFA0] rounded-xl text-[#303638] placeholder:text-[#303638]/50 focus:outline-none focus:border-[#173B43]"
                    />
                  </div>

                  <div className="lg:col-span-2">
                    <select
                      value={filterOperation}
                      onChange={(e) => setFilterOperation(e.target.value as 'todos' | 'alquiler' | 'venta')}
                      className="w-full px-3 py-2.5 text-xs font-medium bg-[#F8F6F1]/60 border border-[#D5BFA0] rounded-xl text-[#303638] focus:outline-none focus:border-[#173B43] cursor-pointer"
                    >
                      <option value="todos">Operación: Todas</option>
                      <option value="venta">En Venta</option>
                      <option value="alquiler">En Alquiler</option>
                    </select>
                  </div>

                  <div className="lg:col-span-2">
                    <select
                      value={filterPropertyType}
                      onChange={(e) => setFilterPropertyType(e.target.value)}
                      className="w-full px-3 py-2.5 text-xs font-medium bg-[#F8F6F1]/60 border border-[#D5BFA0] rounded-xl text-[#303638] focus:outline-none focus:border-[#173B43] cursor-pointer"
                    >
                      <option value="todos">Inmueble: Todos</option>
                      {activePropertyTypes.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="lg:col-span-2">
                    <select
                      value={sortBy}
                      onChange={(e) =>
                        setSortBy(e.target.value as 'fecha_desc' | 'precio_asc' | 'precio_desc')
                      }
                      className="w-full px-3 py-2.5 text-xs font-medium bg-[#F8F6F1]/60 border border-[#D5BFA0] rounded-xl text-[#303638] focus:outline-none focus:border-[#173B43] cursor-pointer"
                    >
                      <option value="fecha_desc">Orden: Más nuevo</option>
                      <option value="precio_asc">Precio: Menor a mayor</option>
                      <option value="precio_desc">Precio: Mayor a menor</option>
                    </select>
                  </div>

                  <div className="lg:col-span-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedFilters((prev) => !prev)}
                      className={`flex-1 py-2.5 px-3 text-xs font-semibold rounded-xl border flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        showAdvancedFilters
                          ? 'bg-[#173B43] text-white border-[#173B43] shadow-xs'
                          : 'bg-[#F8F6F1] text-[#303638] border-[#D5BFA0] hover:bg-white'
                      }`}
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      Filtros
                    </button>
                    <button
                      type="button"
                      onClick={resetFilters}
                      title="Limpiar filtros"
                      className="p-2.5 text-[#303638] hover:text-[#C87955] bg-[#F8F6F1] border border-[#D5BFA0] rounded-xl transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {showAdvancedFilters && (
                  <div className="pt-4 border-t border-[#D5BFA0] space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#173B43] mb-1">
                          Precio Máximo
                        </label>
                        <input
                          type="number"
                          value={filterMaxPrice}
                          onChange={(e) => setFilterMaxPrice(e.target.value)}
                          placeholder="Ej. 200000"
                          className="w-full px-3 py-2 text-xs bg-[#FCFBF7] border border-[#D5BFA0] rounded-sm font-tabular"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#173B43] mb-1">
                          Mínimo de Ambientes
                        </label>
                        <select
                          value={filterMinRooms}
                          onChange={(e) => setFilterMinRooms(Number(e.target.value))}
                          className="w-full px-3 py-2 text-xs bg-[#FCFBF7] border border-[#D5BFA0] rounded-sm"
                        >
                          <option value={0}>Sin mínimo</option>
                          <option value={2}>2+ ambientes</option>
                          <option value={3}>3+ ambientes</option>
                          <option value={4}>4+ ambientes</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#303638] mb-1">
                          Superficie Mínima (m²)
                        </label>
                        <input
                          type="number"
                          value={filterMinSurface}
                          onChange={(e) => setFilterMinSurface(e.target.value)}
                          placeholder="Ej. 100"
                          className="w-full px-3 py-2 text-xs bg-[#F8F6F1]/60 border border-[#D5BFA0] rounded-xl font-tabular text-[#303638] focus:outline-none focus:border-[#173B43]"
                        />
                      </div>
                    </div>

                    <div>
                      <span className="block text-[11px] font-semibold text-[#303638] mb-2">
                        Filtrar por comodidades:
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {activeFeatures.map((feat) => {
                          const selected = filterFeatures.includes(feat);
                          return (
                            <button
                              key={feat}
                              type="button"
                              onClick={() =>
                                setFilterFeatures((prev) =>
                                  selected ? prev.filter((f) => f !== feat) : [...prev, feat]
                                )
                              }
                              className={`px-3 py-1.5 text-xs font-medium rounded-xl border transition-all flex items-center gap-1.5 cursor-pointer ${
                                selected
                                  ? 'bg-[#173B43] text-white border-[#173B43] shadow-xs'
                                  : 'bg-[#F8F6F1] text-[#303638] border-[#D5BFA0] hover:bg-white'
                              }`}
                            >
                              {selected && <Check className="w-3.5 h-3.5" />}
                              {feat}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Editorial Properties Catalog Grid matching Image 1 */}
            <section className="max-w-7xl mx-auto px-3 sm:px-6 py-8 sm:py-14 space-y-5 sm:space-y-8">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 sm:gap-4 border-b border-[#D5BFA0]/70 pb-4 sm:pb-5">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-[10px] sm:text-[11px] uppercase tracking-[0.2em] text-[#C87955] font-semibold block">
                      Colección Residencial
                    </span>
                  </div>
                  <h2 className="text-xl sm:text-4xl font-serif-display font-semibold text-[#173B43]">
                    Propiedades Disponibles
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 sm:gap-4">
                  <div className="flex items-center gap-1.5 text-xs text-[#303638]/75 font-tabular">
                    <span className="w-2 h-2 rounded-full bg-[#173B43] inline-block" />
                    <span>{filteredProperties.length} Inmuebles verificados</span>
                  </div>
                  {currentUser &&
                    currentUser.role !== 'administrador' &&
                    (currentUser.role === 'propietario' ||
                      currentUser.isAlsoOwner ||
                      properties.some((p) => isUserOwnerOfProperty(p, currentUser, users))) && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProperty(null);
                          setIsPropertyFormOpen(true);
                        }}
                        className="px-3.5 sm:px-4 py-2 sm:py-2.5 text-[11px] sm:text-xs uppercase tracking-wider font-semibold text-white bg-[#173B43] hover:bg-[#122e35] rounded-xl transition-all cursor-pointer shadow-xs"
                      >
                        + Publicar Propiedad
                      </button>
                    )}
                  {currentUser &&
                    currentUser.role === 'cliente' &&
                    !currentUser.isAlsoOwner &&
                    !properties.some((p) => isUserOwnerOfProperty(p, currentUser, users)) && (
                    <button
                      type="button"
                      onClick={handleEnableOwnerRole}
                      className="px-3.5 sm:px-4 py-2 sm:py-2.5 text-[11px] sm:text-xs uppercase tracking-wider font-semibold text-white bg-[#C87955] hover:bg-[#b56b49] rounded-xl transition-all cursor-pointer shadow-xs"
                    >
                      Quiero publicar mi propiedad
                    </button>
                  )}
                </div>
              </div>

              {filteredProperties.length === 0 ? (
                <div className="card-floating bg-white border border-[#D5BFA0] rounded-2xl p-8 sm:p-12 text-center space-y-4 shadow-sm">
                  <p className="text-base sm:text-lg font-serif-display font-semibold text-[#303638]">
                    No se encontraron propiedades con los filtros seleccionados.
                  </p>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="px-5 py-2.5 text-xs uppercase tracking-widest font-semibold text-white bg-[#173B43] rounded-xl hover:bg-[#122e35] transition-colors cursor-pointer shadow-xs"
                  >
                    Restablecer filtros
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-5">
                  {filteredProperties.map((prop) => {
                    const isFav = favoriteIds.includes(prop.id);
                    const isComp = comparedIds.includes(prop.id);
                    return (
                      <article
                        key={prop.id}
                        className="property-card card-floating group bg-white border border-[#D5BFA0] overflow-hidden"
                      >
                        <div className="property-card-main">
                          <div
                            onClick={() => setSelectedProperty(prop)}
                            className="property-card-image relative bg-[#F8F6F1] overflow-hidden cursor-pointer"
                          >
                            <img
                              src={prop.images[0] || HERO_IMAGE}
                              alt={prop.title}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                if (e.currentTarget.src !== HERO_IMAGE) {
                                  e.currentTarget.src = HERO_IMAGE;
                                }
                              }}
                              className="w-full h-full object-cover group-hover:scale-104 transition-transform duration-700"
                            />

                            <div className="absolute top-1.5 left-1.5 sm:top-3 sm:left-3 bg-white/95 backdrop-blur-xs text-[#303638] px-1.5 py-0.5 sm:px-3 sm:py-1 text-[7.5px] sm:text-[10px] uppercase tracking-wide sm:tracking-wider font-bold rounded sm:rounded-lg border border-[#D5BFA0]/60 shadow-2xs max-w-[66%] sm:max-w-none leading-tight sm:truncate">
                              {prop.operationType === 'alquiler' ? 'Alquiler' : 'Venta'} · {prop.propertyType}
                            </div>

                            <div
                              className="absolute top-1.5 right-1.5 sm:top-3 sm:right-3 flex items-center gap-1 sm:gap-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => handleToggleCompare(prop.id)}
                                title="Comparar propiedad"
                                className={`p-1.5 sm:p-2 rounded-full transition-colors shadow-2xs cursor-pointer ${
                                  isComp
                                    ? 'bg-[#173B43] text-white'
                                    : 'bg-white/90 text-[#303638] hover:bg-white'
                                }`}
                              >
                                <ArrowLeftRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleFavorite(prop.id)}
                                title="Guardar en favoritos"
                                className={`p-1.5 sm:p-2 rounded-full transition-colors shadow-2xs cursor-pointer ${
                                  isFav
                                    ? 'bg-[#C87955] text-white'
                                    : 'bg-white/90 text-[#303638] hover:bg-white'
                                }`}
                              >
                                <Heart className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${isFav ? 'fill-current' : ''}`} />
                              </button>
                            </div>
                          </div>

                          <div className="property-card-info p-2 sm:p-4 space-y-1 sm:space-y-2">
                            <div className="flex items-center justify-between text-xs gap-1 sm:gap-2">
                              <span className="uppercase tracking-wide sm:tracking-wider text-[#303638]/60 font-semibold text-[8.5px] sm:text-[11px] leading-tight truncate">
                                {prop.location}
                              </span>
                              <span
                                className={`text-[7.5px] sm:text-[10px] uppercase tracking-wider font-bold px-1.5 sm:px-2.5 py-0.5 rounded-full border shrink-0 ${
                                  prop.availability === 'disponible'
                                    ? 'bg-[#E5ECE4] text-[#173B43] border-[#C6D6C4]'
                                    : prop.availability === 'reservada'
                                    ? 'bg-amber-100 text-amber-900 border-amber-300'
                                    : 'bg-red-100 text-red-800 border-red-300'
                                }`}
                              >
                                {prop.availability}
                              </span>
                            </div>

                            <h3
                              onClick={() => setSelectedProperty(prop)}
                              className="text-[11.5px] sm:text-base font-serif-display font-semibold text-[#303638] group-hover:text-[#173B43] transition-colors line-clamp-1 sm:line-clamp-2 cursor-pointer leading-tight sm:leading-snug"
                            >
                              {prop.title}
                            </h3>

                            <p
                              onClick={() => setSelectedProperty(prop)}
                              title="Entrar para ver la descripción completa"
                              className="text-[10px] sm:text-xs text-[#303638]/75 line-clamp-1 sm:line-clamp-2 leading-snug sm:leading-relaxed cursor-pointer hover:text-[#173B43] transition-colors"
                            >
                              {prop.description}
                            </p>
                          </div>
                        </div>

                        <div className="property-card-footer px-2 pb-2 pt-1.5 sm:px-4 sm:pb-4 sm:pt-3 border-t border-[#D5BFA0]/50 space-y-1.5 sm:space-y-2.5">
                          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-baseline justify-between gap-0.5 sm:gap-x-3 sm:gap-y-1">
                            <div className="min-w-0">
                              <span className="hidden sm:block text-[10px] uppercase tracking-wider text-[#303638]/50 font-bold">
                                Precio
                              </span>
                              <span className="text-[11.5px] sm:text-base font-bold font-tabular text-[#173B43] block truncate">
                                {prop.currency} {prop.price.toLocaleString()}
                              </span>
                            </div>
                            <span className="text-[9px] sm:text-xs text-[#303638]/70 font-tabular leading-tight truncate">
                              {prop.bedrooms} dorm. · {prop.bathrooms} baños · {prop.surface} m²
                            </span>
                          </div>

                          {canUserEditProperty(prop, currentUser, users, operations) ? (
                            <div className="flex items-center gap-1 sm:gap-2">
                              <button
                                type="button"
                                onClick={() => setSelectedProperty(prop)}
                                className="flex-1 py-1 sm:py-2 px-1.5 sm:px-3 text-[10px] sm:text-xs uppercase tracking-wide sm:tracking-wider font-semibold text-[#303638] bg-[#F8F6F1] hover:bg-[#173B43] hover:text-white border border-[#D5BFA0] rounded-lg sm:rounded-xl transition-all flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer"
                              >
                                <span>Ver</span>
                                <ArrowRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingProperty(prop);
                                  setIsPropertyFormOpen(true);
                                }}
                                className="flex-1 py-1 sm:py-2 px-1.5 sm:px-3 text-[10px] sm:text-xs uppercase tracking-wide sm:tracking-wider font-semibold text-white bg-[#173B43] hover:bg-[#122e35] rounded-lg sm:rounded-xl transition-all flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer shadow-xs"
                                title="Editar ficha de esta propiedad"
                              >
                                <Edit3 className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                                <span>Editar</span>
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setSelectedProperty(prop)}
                              className="w-full py-1 sm:py-2 px-2 sm:px-4 text-[10px] sm:text-xs uppercase tracking-wide sm:tracking-wider font-semibold text-[#303638] bg-[#F8F6F1] hover:bg-[#173B43] hover:text-white border border-[#D5BFA0] rounded-lg sm:rounded-xl transition-all flex items-center justify-center gap-1 sm:gap-2 cursor-pointer shadow-2xs"
                            >
                              <span>Ver Propiedad</span>
                              <ArrowRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ===================================================================
            VIEW 2: BUSCADOR INTELIGENTE CON IA
           =================================================================== */}
        {activeSection === 'buscador_ia' && (
          <AIChatAssistant
            properties={approvedProperties}
            onSelectProperty={(prop) => setSelectedProperty(prop)}
            onGoToCatalog={() => setActiveSection('catalogo')}
            initialPrompt={aiQuery}
            currentUser={currentUser}
          />
        )}

        {/* ===================================================================
            VIEW 3: COMPARADOR DE PROPIEDADES (PROPIO DE CADA USUARIO)
           =================================================================== */}
        {activeSection === 'comparador' && (
          <ComparatorView
            comparedProperties={comparedProperties}
            allFeatures={activeFeatures}
            onRemoveFromCompare={handleToggleCompare}
            onClearCompare={handleClearCompare}
            onSelectProperty={(prop) => setSelectedProperty(prop)}
            onGoToCatalog={() => setActiveSection('catalogo')}
          />
        )}

        {/* ===================================================================
            VIEW 4: PANEL ESPECÍFICO DEL USUARIO LOGUEADO
           =================================================================== */}
        {activeSection === 'panel_rol' && currentUser && (
          <RoleWorkspaceView
            currentUser={currentUser}
            activeSubView={activeSubView}
            onChangeSubView={setActiveSubView}
            users={users}
            allProperties={properties}
            favoriteIds={favoriteIds}
            allVisits={visits}
            allInquiries={inquiries}
            allOperations={operations}
            contracts={contracts}
            claims={scopedClaims}
            categories={categories}
            onEnableOwnerRole={handleEnableOwnerRole}
            onOpenProfileModal={() => openAuthModal('profile')}
            onOpenNewProperty={() => {
              setEditingProperty(null);
              setIsPropertyFormOpen(true);
            }}
            onOpenEditProperty={(prop) => {
              if (isPropertyConcretada(prop, operations) && currentUser?.role !== 'administrador') {
                notify(
                  'error',
                  'Acción no permitida',
                  'No se permite realizar estas acciones porque la propiedad ya está concretada.'
                );
                return;
              }
              setEditingProperty(prop);
              setIsPropertyFormOpen(true);
            }}
            onSelectProperty={(prop) => setSelectedProperty(prop)}
            onDeleteProperty={handleDeleteProperty}
            onUpdateAvailability={handleUpdateAvailability}
            onOwnerRequestAgent={handleOwnerRequestAgent}
            onAgentRespondAssignment={handleAgentRespondAssignment}
            onAdminConfirmAgentAssignment={handleAdminConfirmAgentAssignment}
            onModerateProperty={handleModerateProperty}
            onToggleFavorite={handleToggleFavorite}
            onUpdateVisit={handleUpdateVisit}
            onSendChatMessage={handleSendChatMessage}
            onUpdateOperation={handleUpdateOperation}
            onCounterOffer={handleCounterOffer}
            onConfirmContract={handleConfirmContract}
            onCreateClaim={handleCreateClaim}
            onResolveClaim={handleResolveClaim}
            onUpdateClaimStatus={handleUpdateClaimStatus}
            onSendClaimMessage={handleSendClaimMessage}
            selectedClaimId={selectedClaimId}
            onSelectClaimId={setSelectedClaimId}
            onUpdateUserAdmin={handleUpdateUserAdmin}
            onAddCategory={handleAddCategory}
            onToggleCategory={handleToggleCategory}
            onDeleteCategory={handleDeleteCategory}
            onNotify={notify}
          />
        )}
      </main>

      {/* =====================================================================
          MODALS
         ===================================================================== */}
      {selectedProperty && (
        <PropertyDetailModal
          property={selectedProperty}
          currentUser={currentUser}
          users={users}
          allOperations={operations}
          isFavorite={favoriteIds.includes(selectedProperty.id)}
          isCompared={comparedIds.includes(selectedProperty.id)}
          aiReason={
            aiResult?.recommendations.find((r) => r.propertyId === selectedProperty.id)?.explanation
          }
          aiScore={
            aiResult?.recommendations.find((r) => r.propertyId === selectedProperty.id)?.matchScore
          }
          inquiries={inquiries}
          onClose={() => setSelectedProperty(null)}
          onOpenEditProperty={(prop) => {
            if (isPropertyConcretada(prop, operations) && currentUser?.role !== 'administrador') {
              notify(
                'error',
                'Acción no permitida',
                'No se permite realizar estas acciones porque la propiedad ya está concretada.'
              );
              return;
            }
            setSelectedProperty(null);
            setEditingProperty(prop);
            setIsPropertyFormOpen(true);
          }}
          onDeleteProperty={handleDeleteProperty}
          onRequireLogin={() => openAuthModal('login')}
          onToggleFavorite={handleToggleFavorite}
          onToggleCompare={handleToggleCompare}
          onRequestVisit={handleRequestVisit}
          onSendChatMessage={handleSendChatMessage}
          onRequestOperation={handleRequestOperation}
          onNotify={notify}
        />
      )}

      {/* Cartel Modal de Confirmación para Eliminar Propiedad de la Base de Datos */}
      {propertyToDelete && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#1F241F]/70 p-4 overflow-y-auto backdrop-blur-xs">
          <div className="relative w-full max-w-lg bg-[#FCFBF7] border-2 border-[#173B43] rounded-md overflow-hidden my-8 shadow-2xl flex flex-col">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 bg-[#173B43] text-white">
              <div className="flex items-center gap-2.5">
                <Trash2 className="w-5 h-5 text-[#D5BFA0]" />
                <h3 className="text-base font-serif-display font-semibold text-white">
                  Confirmar eliminación
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPropertyToDelete(null)}
                disabled={isDeletingProperty}
                className="p-1 text-[#D5BFA0] hover:text-white rounded-sm hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-6 space-y-5 text-[#303638]">
              <p className="text-sm font-bold text-[#173B43] leading-relaxed">
                ¿Eliminar la publicación &ldquo;{propertyToDelete.title}&rdquo;? Esta acción no se puede deshacer.
              </p>

              <div className="p-3.5 bg-amber-50/90 border border-amber-300 rounded-sm text-xs text-amber-950 space-y-1">
                <div className="font-bold text-[#173B43]">Advertencia de borrado de base de datos:</div>
                <p className="leading-relaxed text-[#303638]/90">
                  El inmueble será eliminado de manera permanente y se retirará automáticamente del catálogo público y de los paneles de gestión.
                </p>
              </div>

              {/* Actions */}
              <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-[#D5BFA0]">
                <button
                  type="button"
                  onClick={() => setPropertyToDelete(null)}
                  disabled={isDeletingProperty}
                  className="px-4 py-2 text-xs font-bold text-[#173B43] bg-white border border-[#D5BFA0] rounded-sm hover:bg-[#F8F6F1] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteProperty}
                  disabled={isDeletingProperty}
                  className="px-4.5 py-2 text-xs font-bold text-white bg-red-600 rounded-sm hover:bg-red-700 disabled:opacity-50 cursor-pointer shadow-xs inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {isDeletingProperty ? 'Eliminando...' : 'Eliminar publicación'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <PropertyFormModal
        isOpen={isPropertyFormOpen}
        editingProperty={editingProperty}
        currentUser={currentUser}
        availableAgents={availableAgents}
        categories={categories}
        onClose={() => {
          setIsPropertyFormOpen(false);
          setEditingProperty(null);
        }}
        onSave={handleSaveProperty}
        onNotify={notify}
      />

      <AuthProfileModal
        isOpen={isAuthModalOpen}
        initialMode={authModalMode}
        currentUser={currentUser}
        onClose={() => setIsAuthModalOpen(false)}
        onGoogleLogin={handleGoogleLogin}
        onLoginSubmit={handleLoginSubmit}
        onRegisterSubmit={handleRegisterSubmit}
        onPasswordReset={handlePasswordReset}
        onUpdateProfile={handleUpdateProfile}
        onDeleteOwnProfile={handleDeleteOwnProfile}
        onEnableOwnerRole={handleEnableOwnerRole}
        onQuickRoleLogin={handleQuickRoleLogin}
      />

      {/* Responsive Logout Confirmation Modal */}
      {isLogoutConfirmOpen && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="logout-confirm-title"
          aria-describedby="logout-confirm-desc"
          className="fixed inset-0 z-[210] flex items-center justify-center bg-[#1F241F]/65 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isLoggingOut) {
              setIsLogoutConfirmOpen(false);
            }
          }}
        >
          <div className="relative w-full max-w-sm sm:max-w-md bg-[#FCFBF7] border border-[#D5BFA0] rounded-xl overflow-hidden shadow-2xl flex flex-col">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 bg-[#173B43] text-[#FCFBF7]">
              <div className="flex items-center gap-2 min-w-0">
                <LogOut className="w-4 h-4 text-[#D5BFA0] shrink-0" />
                <h3
                  id="logout-confirm-title"
                  className="text-base font-serif-display font-semibold text-white truncate"
                >
                  Cerrar sesión
                </h3>
              </div>
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={() => setIsLogoutConfirmOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[#D5BFA0] hover:text-white rounded-md hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
                aria-label="Cancelar y cerrar confirmación"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 text-[#303638]">
              <div className="space-y-1.5">
                <p
                  id="logout-confirm-desc"
                  className="text-sm sm:text-base font-semibold text-[#173B43] leading-snug"
                >
                  ¿Estás seguro de cerrar sesión?
                </p>
                <p className="text-xs text-[#303638]/80 leading-relaxed">
                  Si confirmás, saldrás de tu cuenta actual y podrás volver a ingresar cuando quieras.
                </p>
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 pt-3 border-t border-[#D5BFA0]">
                <button
                  type="button"
                  disabled={isLoggingOut}
                  onClick={() => setIsLogoutConfirmOpen(false)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-[40px] px-4 py-2 text-xs font-semibold text-[#173B43] bg-white border border-[#D5BFA0] rounded-lg hover:bg-[#F8F6F1] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={isLoggingOut}
                  onClick={handleLogout}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#173B43] hover:bg-[#122e35] rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {isLoggingOut ? 'Cerrando sesión...' : 'Sí, cerrar sesión'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mobile App Bottom Tab Navigation (fija en celular y tablet <lg en todas las secciones) */}
      <nav
        aria-label="Navegación móvil"
        className={`${
          activeSection === 'buscador_ia' ? 'hidden sm:block lg:hidden' : 'lg:hidden'
        } fixed bottom-0 left-0 right-0 z-30 bg-[#F8F6F1]/95 backdrop-blur-md border-t border-[#D5BFA0] shadow-[0_-4px_20px_rgba(23,59,67,0.08)]`}
      >
        <div className="grid grid-cols-4 h-14 items-center max-w-xl mx-auto">
          <button
            type="button"
            onClick={() => setActiveSection('catalogo')}
            className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
              activeSection === 'catalogo' ? 'text-[#173B43]' : 'text-[#303638]/60'
            }`}
          >
            <Home className={`w-4 h-4 ${activeSection === 'catalogo' ? 'text-[#C87955]' : ''}`} />
            <span>Catálogo</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSection('buscador_ia')}
            className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
              activeSection === 'buscador_ia' ? 'text-[#173B43]' : 'text-[#303638]/60'
            }`}
          >
            <Sparkles className={`w-4 h-4 ${activeSection === 'buscador_ia' ? 'text-[#C87955]' : 'text-[#C87955]'}`} />
            <span>Asistente IA</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSection('comparador')}
            className={`relative h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
              activeSection === 'comparador' ? 'text-[#173B43]' : 'text-[#303638]/60'
            }`}
          >
            <div className="relative">
              <ArrowLeftRight className={`w-4 h-4 ${activeSection === 'comparador' ? 'text-[#C87955]' : ''}`} />
              {comparedIds.length > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[#173B43] text-white text-[9px] font-bold flex items-center justify-center">
                  {comparedIds.length}
                </span>
              )}
            </div>
            <span>Comparar</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (currentUser) {
                setActiveSection('panel_rol');
              } else {
                openAuthModal('login');
              }
            }}
            className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
              activeSection === 'panel_rol' ? 'text-[#173B43]' : 'text-[#303638]/60'
            }`}
          >
            {currentUser ? (
              <LayoutDashboard
                className={`w-4 h-4 ${activeSection === 'panel_rol' ? 'text-[#C87955]' : ''}`}
              />
            ) : (
              <LogIn
                className={`w-4 h-4 ${activeSection === 'panel_rol' ? 'text-[#C87955]' : ''}`}
              />
            )}
            <span>{currentUser ? 'Mi Espacio' : 'Ingresar'}</span>
          </button>
        </div>
      </nav>
    </div>
  );
}

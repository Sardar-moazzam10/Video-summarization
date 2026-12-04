"""
User models - Pydantic schemas
"""
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from typing import List, Optional, Literal
from datetime import datetime


class UserCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: str = Field(..., min_length=8)
    # Single optional display name — split into firstName/lastName server-side.
    name: Optional[str] = Field(default="", max_length=100)
    # Legacy identity fields — now optional and auto-filled by the auth service
    # (username is generated from the email) so signup only needs email+password+name.
    firstName: Optional[str] = Field(default=None, max_length=50)
    lastName: Optional[str] = Field(default=None, max_length=50)
    username: Optional[str] = Field(default=None, min_length=3, max_length=30)
    # Deliberately no role field. Public registration can only create users;
    # privileged roles are assigned by the protected admin API.


class UserLogin(BaseModel):
    login: str  # username or email
    password: str


class UserResponse(BaseModel):
    firstName: str
    lastName: str
    email: str
    username: str
    role: str


class UserUpdate(BaseModel):
    firstName: Optional[str] = None
    lastName: Optional[str] = None
    email: Optional[EmailStr] = None
    # Usernames sit in URL paths, so keep them to URL-safe characters.
    username: Optional[str] = Field(default=None, min_length=3, max_length=30, pattern=r"^[A-Za-z0-9._-]+$")
    # Required to change your own email: it is where password resets are sent.
    currentPassword: Optional[str] = None


class PasswordUpdate(BaseModel):
    oldPassword: str
    newPassword: str = Field(..., min_length=8)


class PasswordReset(BaseModel):
    reset_token: str = Field(..., min_length=32, max_length=256)
    password: str = Field(..., min_length=8)


class VerificationCode(BaseModel):
    email: EmailStr
    code: str = Field(..., min_length=6, max_length=6)


class HistoryItem(BaseModel):
    username: str
    type: Literal["watch", "search", "transcript-view", "merge"]
    videoId: Optional[str] = None
    query: Optional[str] = None
    title: Optional[str] = None
    jobId: Optional[str] = None          # for merge type — links back to the result page
    videoCount: Optional[int] = None     # for merge type — how many videos were merged
    # merge type: source video ids so the Library can show thumbnails. Capped at the
    # product's 5-source limit; these are YouTube ids, never URLs.
    videoIds: Optional[List[str]] = Field(default=None, max_length=5)
    # The page this came from (search, keyword, discover, reels), so the Library can group by it.
    origin: Optional[Literal["search", "keyword", "discover", "reels"]] = None
    timestamp: datetime = Field(default_factory=datetime.utcnow)


class AccountDeletion(BaseModel):
    password: str = ""
